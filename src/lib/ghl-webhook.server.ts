import { isBookingType } from "@/lib/booking-types";
import { verifyBookingToken } from "@/lib/booking-token.server";
import { GHL_SECRET_HEADER, checkGhlSecret, parseGhlWebhook } from "@/lib/ghl-webhook";

/**
 * Webhook HighLevel (LeadConnector) — action « Webhook » des workflows.
 *
 * Même corrélation et mêmes écritures que le webhook iClosed, qui reste en
 * place pour les anciens rendez-vous :
 *   1. identifiant du rendez-vous (`ghl:<appointmentId>` dans iclosed_event_id)
 *   2. client_ref (token signé `utm_booking_token`, sinon `utm_client_ref`) + type
 *   3. e-mail + type, le plus récent
 * Aucune donnée personnelle n'est journalisée.
 */

type SupabaseAdmin = Awaited<
  typeof import("@/integrations/supabase/client.server")
>["supabaseAdmin"];

/** Ne fait jamais confiance à un user_id reçu : seul le token signé en donne un. */
async function resolveFromBookingToken(
  rawToken: string | undefined,
  supabaseAdmin: SupabaseAdmin,
): Promise<{ userId: string; clientRef: string } | null> {
  if (!rawToken) return null;
  const verified = verifyBookingToken(rawToken);
  if (!verified) {
    console.info("[ghl webhook] booking token present but invalid");
    return null;
  }
  const { data, error } = await supabaseAdmin
    .from("booking_correlations")
    .select("user_id, client_ref, booking_type, expires_at")
    .eq("sid", verified.sid)
    .maybeSingle();
  if (error || !data) {
    console.info("[ghl webhook] correlation not found");
    return null;
  }
  const expiresAt = new Date(data.expires_at as string).getTime();
  if (Number.isNaN(expiresAt) || expiresAt < Date.now()) {
    console.info("[ghl webhook] correlation expired");
    return null;
  }
  if (!isBookingType(data.booking_type as string)) return null;
  return { userId: data.user_id as string, clientRef: data.client_ref as string };
}

export async function handleGhlWebhook(request: Request): Promise<Response> {
  const check = checkGhlSecret(
    request.headers.get(GHL_SECRET_HEADER),
    process.env["GHL_WEBHOOK_SECRET"],
  );
  if (check === "not_configured") {
    console.error("[ghl webhook] missing GHL_WEBHOOK_SECRET");
    return new Response("Webhook not configured", { status: 503 });
  }
  if (check !== "ok") return new Response("Unauthorized", { status: 401 });

  const MAX_BODY = 64 * 1024;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY) return new Response("Payload too large", { status: 413 });
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY) return new Response("Payload too large", { status: 413 });

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  const parsed = parseGhlWebhook(payload);
  if (parsed.kind === "ignored") {
    console.info("[ghl webhook] ignored", { reason: parsed.reason });
    return Response.json({ ok: true, ignored: true });
  }
  if (parsed.kind === "invalid") {
    return new Response(
      parsed.reason === "missing_start_time" ? "Missing startTime" : "Invalid payload",
      { status: 400 },
    );
  }
  const event = parsed.event;
  const { action, bookingType, eventId, email } = event;

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const correlation = await resolveFromBookingToken(event.bookingToken, supabaseAdmin);
  let userId = correlation?.userId ?? null;
  let userFromEmail = false;
  const clientRef = correlation?.clientRef ?? event.clientRef;

  // Rattachement par e-mail (serveur uniquement).
  if (!userId && email) {
    const { data: found, error: findErr } = await supabaseAdmin.rpc("find_user_id_by_email", {
      _email: email,
    });
    if (findErr) console.error("[ghl webhook] email lookup failed", findErr.message);
    else if (found) {
      userId = found as string;
      userFromEmail = true;
    }
  }

  // Corrélation : identifiant du rendez-vous -> client_ref -> e-mail.
  let rowId: string | null = null;
  if (eventId) {
    const { data } = await supabaseAdmin
      .from("bookings")
      .select("id")
      .eq("iclosed_event_id", eventId)
      .maybeSingle();
    rowId = data?.id ?? null;
  }
  if (!rowId && clientRef) {
    const { data } = await supabaseAdmin
      .from("bookings")
      .select("id")
      .eq("client_ref", clientRef)
      .eq("booking_type", bookingType)
      .maybeSingle();
    rowId = data?.id ?? null;
  }
  if (!rowId && email) {
    const { data } = await supabaseAdmin
      .from("bookings")
      .select("id")
      .eq("email", email)
      .eq("booking_type", bookingType)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    rowId = data?.id ?? null;
  }

  if (action === "cancelled") {
    if (!rowId) return Response.json({ ok: true, matched: false });
    const { error } = await supabaseAdmin
      .from("bookings")
      .update({
        status: "cancelled",
        status_norm: "cancelled",
        canceled_at: new Date().toISOString(),
        ...(eventId ? { iclosed_event_id: eventId } : {}),
      })
      .eq("id", rowId);
    if (error) {
      console.error("[ghl webhook] cancel failed", error.message);
      return new Response("Update failed", { status: 500 });
    }
    return Response.json({ ok: true, action, matched: true });
  }

  const slot = event.slot;
  if (!slot) return new Response("Missing startTime", { status: 400 });

  const common = {
    booking_type: bookingType,
    email: email ?? "unknown@unknown.invalid",
    name: event.name ?? null,
    phone: event.phone ?? null,
    meeting_date: slot.date,
    meeting_time: slot.time,
    meeting_at: slot.at,
    timezone: event.timezone,
    meeting_location: event.location ?? null,
    iclosed_event_id: eventId ?? null,
    status: "pending",
    status_norm: "confirmed" as const,
    canceled_at: null,
    rescheduled_from: null,
    // Un nouveau créneau doit redéclencher les rappels.
    reminder_24h_sent_at: null,
    reminder_2h_sent_at: null,
  };

  if (rowId) {
    // Ne jamais écraser un propriétaire déjà résolu : sans token signé, la
    // colonne user_id reste intacte.
    const { error } = await supabaseAdmin
      .from("bookings")
      .update(userId && !userFromEmail ? { ...common, user_id: userId } : common)
      .eq("id", rowId);
    if (!error && userId && userFromEmail) {
      await supabaseAdmin
        .from("bookings")
        .update({ user_id: userId })
        .eq("id", rowId)
        .is("user_id", null);
    }
    if (error) {
      console.error("[ghl webhook] update failed", error.message);
      return new Response("Update failed", { status: 500 });
    }
    return Response.json({ ok: true, action, matched: true, userResolved: !!userId });
  }

  const { error } = await supabaseAdmin.from("bookings").insert({
    ...common,
    user_id: userId,
    client_ref: clientRef ?? crypto.randomUUID(),
  });
  if (error) {
    console.error("[ghl webhook] insert failed", error.message);
    return new Response("Insert failed", { status: 500 });
  }
  return Response.json({ ok: true, action, matched: false, created: true, userResolved: !!userId });
}
