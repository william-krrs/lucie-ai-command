import { afterEach, describe, expect, it } from "vitest";
import {
  GHL_SECRET_HEADER,
  checkGhlSecret,
  ghlSlot,
  parseGhlWebhook,
} from "../src/lib/ghl-webhook";
import { handleGhlWebhook } from "../src/lib/ghl-webhook.server";

const DEMO_CALENDAR = "ynXn0SVC2qxf1ZZTvdrM";
const DISCOVERY_CALENDAR = "94TrLvHMiA338YRQauay";

function payload(calendar: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    email: "Client@Example.com",
    full_name: "Jean Dupont",
    first_name: "Jean",
    last_name: "Dupont",
    phone: "+33600000000",
    calendar: {
      id: DEMO_CALENDAR,
      appointmentId: "appt_123",
      startTime: "2026-12-30T14:30:00",
      selectedTimezone: "Europe/Paris",
      status: "booked",
      appoinmentStatus: "confirmed",
      address: "https://meet.example.com/abc",
      ...calendar,
    },
    ...extra,
  };
}

function event(input: unknown) {
  const result = parseGhlWebhook(input);
  if (result.kind !== "event") throw new Error(`expected an event, got ${result.kind}`);
  return result.event;
}

describe("webhook GHL — rendez-vous confirmé", () => {
  it("crée un RDV Démo avec l'identifiant préfixé ghl:", () => {
    const e = event(payload({}));
    expect(e.action).toBe("booked");
    expect(e.bookingType).toBe("r2_demo");
    expect(e.eventId).toBe("ghl:appt_123");
    expect(e.email).toBe("client@example.com");
    expect(e.name).toBe("Jean Dupont");
    expect(e.phone).toBe("+33600000000");
    expect(e.location).toBe("https://meet.example.com/abc");
    expect(e.slot).toEqual({ date: "2026-12-30", time: "14:30", at: "2026-12-30T13:30:00.000Z" });
  });

  it("l'autre agenda connu est un RDV Découverte", () => {
    expect(event(payload({ id: DISCOVERY_CALENDAR })).bookingType).toBe("r1_discovery");
  });

  it("agenda inconnu : type déduit du nom, sinon ignoré", () => {
    expect(
      event(payload({ id: "autre", calendarName: "Mise en service Lucie" })).bookingType,
    ).toBe("setup_test");
    expect(parseGhlWebhook(payload({ id: "autre", calendarName: "Appel" }))).toEqual({
      kind: "ignored",
      reason: "unknown_calendar",
    });
    expect(parseGhlWebhook(payload({ id: "autre" }))).toEqual({
      kind: "ignored",
      reason: "unknown_calendar",
    });
  });

  it("statuts new et booked créent aussi le rendez-vous", () => {
    expect(event(payload({ status: "new", appoinmentStatus: undefined })).action).toBe("booked");
    expect(event(payload({ status: undefined, appointmentStatus: "booked", appoinmentStatus: undefined })).action).toBe("booked");
  });

  it("nom reconstitué à partir du prénom et du nom", () => {
    const input = payload({});
    delete (input as Record<string, unknown>)["full_name"];
    expect(event(input).name).toBe("Jean Dupont");
  });

  it("lit le token de corrélation, y compris dans une URL transmise", () => {
    expect(event(payload({}, { utm_booking_token: "aaa.bbb.ccc" })).bookingToken).toBe("aaa.bbb.ccc");
    const viaUrl = event(
      payload({}, {
        contact: {
          attributionSource: {
            url: "https://api.leadconnectorhq.com/widget/bookings/demo-lucie?utm_booking_token=aaa.bbb.ccc&utm_client_ref=3f2504e0-4f89-41d3-9a0c-0305e82c3301",
          },
        },
      }),
    );
    expect(viaUrl.bookingToken).toBe("aaa.bbb.ccc");
    expect(viaUrl.clientRef).toBe("3f2504e0-4f89-41d3-9a0c-0305e82c3301");
  });

  it("sans startTime exploitable, la charge utile est invalide", () => {
    expect(parseGhlWebhook(payload({ startTime: "demain" }))).toEqual({
      kind: "invalid",
      reason: "missing_start_time",
    });
  });
});

describe("webhook GHL — annulation et statuts ignorés", () => {
  it("cancelled => annulation, sans exiger de date", () => {
    const e = event(payload({ appoinmentStatus: "cancelled", startTime: undefined }));
    expect(e.action).toBe("cancelled");
    expect(e.eventId).toBe("ghl:appt_123");
    expect(e.slot).toBeUndefined();
  });

  it("l'annulation prime sur status = booked", () => {
    expect(event(payload({ status: "booked", appointmentStatus: "cancelled" })).action).toBe("cancelled");
  });

  it("noshow et invalid sont ignorés", () => {
    for (const status of ["noshow", "no_show", "invalid"]) {
      expect(parseGhlWebhook(payload({ appoinmentStatus: status }))).toEqual({
        kind: "ignored",
        reason: "status",
      });
    }
  });

  it("charge utile sans objet calendar : ignorée", () => {
    expect(parseGhlWebhook({ email: "a@b.fr" })).toEqual({ kind: "ignored", reason: "no_calendar" });
  });
});

describe("webhook GHL — fuseaux horaires", () => {
  it("sans décalage : heure murale dans selectedTimezone (hiver et été)", () => {
    expect(ghlSlot("2026-12-30T14:30:00", "Europe/Paris")).toEqual({
      date: "2026-12-30", time: "14:30", at: "2026-12-30T13:30:00.000Z",
    });
    expect(ghlSlot("2026-07-10T09:00:00", "Europe/Paris")).toEqual({
      date: "2026-07-10", time: "09:00", at: "2026-07-10T07:00:00.000Z",
    });
    expect(ghlSlot("2026-12-30 14:30:00", "America/New_York")?.at).toBe("2026-12-30T19:30:00.000Z");
  });

  it("avec Z ou décalage : instant exact, affiché dans le fuseau choisi", () => {
    expect(ghlSlot("2026-12-30T13:30:00Z", "Europe/Paris")).toEqual({
      date: "2026-12-30", time: "14:30", at: "2026-12-30T13:30:00.000Z",
    });
    expect(ghlSlot("2026-12-30T23:30:00-05:00", "Europe/Paris")).toEqual({
      date: "2026-12-31", time: "05:30", at: "2026-12-31T04:30:00.000Z",
    });
  });

  it("fuseau absent ou invalide : Europe/Paris", () => {
    expect(event(payload({ selectedTimezone: undefined })).timezone).toBe("Europe/Paris");
    expect(event(payload({ selectedTimezone: "Pas un fuseau !" })).slot?.at).toBe("2026-12-30T13:30:00.000Z");
  });
});

describe("webhook GHL — secret", () => {
  const original = process.env["GHL_WEBHOOK_SECRET"];
  afterEach(() => {
    if (original === undefined) delete process.env["GHL_WEBHOOK_SECRET"];
    else process.env["GHL_WEBHOOK_SECRET"] = original;
  });

  function request(headers: Record<string, string>, body: unknown = payload({})) {
    return new Request("https://example.test/api/public/hooks/ghl", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  it("comparaison du secret", () => {
    expect(checkGhlSecret("abc", undefined)).toBe("not_configured");
    expect(checkGhlSecret("abc", "")).toBe("not_configured");
    expect(checkGhlSecret(null, "abc")).toBe("unauthorized");
    expect(checkGhlSecret("abd", "abc")).toBe("unauthorized");
    expect(checkGhlSecret("abcd", "abc")).toBe("unauthorized");
    expect(checkGhlSecret("abc", "abc")).toBe("ok");
  });

  it("secret absent côté serveur => 503", async () => {
    delete process.env["GHL_WEBHOOK_SECRET"];
    const res = await handleGhlWebhook(request({ [GHL_SECRET_HEADER]: "peu-importe" }));
    expect(res.status).toBe(503);
  });

  it("mauvais secret ou en-tête manquant => 401", async () => {
    process.env["GHL_WEBHOOK_SECRET"] = "bon-secret";
    expect((await handleGhlWebhook(request({ [GHL_SECRET_HEADER]: "mauvais" }))).status).toBe(401);
    expect((await handleGhlWebhook(request({}))).status).toBe(401);
  });

  it("le secret n'est jamais accepté dans l'URL", async () => {
    process.env["GHL_WEBHOOK_SECRET"] = "bon-secret";
    const res = await handleGhlWebhook(
      new Request("https://example.test/api/public/hooks/ghl?token=bon-secret&secret=bon-secret", {
        method: "POST",
        body: JSON.stringify(payload({})),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("bon secret : agenda inconnu ou absence ignorés sans écriture", async () => {
    process.env["GHL_WEBHOOK_SECRET"] = "bon-secret";
    const headers = { [GHL_SECRET_HEADER]: "bon-secret" };
    const unknown = await handleGhlWebhook(request(headers, payload({ id: "autre" })));
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual({ ok: true, ignored: true });
    const noshow = await handleGhlWebhook(request(headers, payload({ appoinmentStatus: "noshow" })));
    expect(await noshow.json()).toEqual({ ok: true, ignored: true });
    expect((await handleGhlWebhook(request(headers, "{pas du json"))).status).toBe(400);
  });
});
