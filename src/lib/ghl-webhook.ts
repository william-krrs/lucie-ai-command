import { z } from "zod";
import { bookingTypeFromIclosedName, type BookingType } from "@/lib/booking-types";
import { splitIclosedDateTime, type IclosedBookingSlot } from "@/lib/iclosed-booking-time";

/**
 * Lecture de la charge utile de l'action « Webhook » standard des workflows
 * HighLevel (LeadConnector). Module pur : aucune écriture, aucun secret.
 */

export const GHL_SECRET_HEADER = "x-lucie-webhook-secret";
/** Préfixe des identifiants HighLevel rangés dans `bookings.iclosed_event_id`. */
export const GHL_EVENT_PREFIX = "ghl:";

/** Agendas HighLevel connus → type métier du rendez-vous. */
export const GHL_CALENDAR_BOOKING_TYPES: Record<string, BookingType> = {
  ynXn0SVC2qxf1ZZTvdrM: "r2_demo",
  "94TrLvHMiA338YRQauay": "r1_discovery",
};

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : null;
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : undefined;
}

/** Comparaison en temps constant (ne s'arrête pas au premier écart). */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

export type GhlSecretCheck = "ok" | "not_configured" | "unauthorized";

export function checkGhlSecret(
  received: string | null | undefined,
  configured: string | null | undefined,
): GhlSecretCheck {
  if (!configured) return "not_configured";
  if (!received) return "unauthorized";
  return constantTimeEqual(received, configured) ? "ok" : "unauthorized";
}

export type GhlStatus = "booked" | "cancelled" | "ignored";

function normalizeStatus(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.toLowerCase().replace(/[^a-z]/g, "");
  return normalized || null;
}

/**
 * cancelled → annulation ; noshow / invalid → ignoré ; confirmed / new /
 * booked → création ou mise à jour. Tout autre statut (ou aucun) est ignoré.
 */
export function ghlStatusFrom(calendar: Rec): GhlStatus {
  const statuses = [calendar["appoinmentStatus"], calendar["appointmentStatus"], calendar["status"]]
    .map(normalizeStatus)
    .filter((s): s is string => s !== null);
  if (statuses.some((s) => s === "cancelled" || s === "canceled")) return "cancelled";
  if (statuses.some((s) => s === "noshow" || s === "invalid")) return "ignored";
  if (statuses.some((s) => s === "confirmed" || s === "new" || s === "booked")) return "booked";
  return "ignored";
}

/** Type métier : identifiant d'agenda, sinon nom d'agenda, sinon inconnu. */
export function ghlBookingTypeFrom(calendar: Rec): BookingType | null {
  const id = text(calendar["id"], 100);
  const byId = id ? GHL_CALENDAR_BOOKING_TYPES[id] : undefined;
  if (byId) return byId;
  return bookingTypeFromIclosedName(text(calendar["calendarName"], 200));
}

/**
 * startTime sans décalage = heure murale dans `timeZone` ; avec décalage ou
 * `Z` = instant exact, affiché dans `timeZone`.
 */
export function ghlSlot(startTime: unknown, timeZone: string): IclosedBookingSlot | null {
  const value = text(startTime, 64);
  return value ? splitIclosedDateTime(value, timeZone) : null;
}

/** Cherche un paramètre de suivi : clé exacte, sinon dans une URL transmise. */
function findTracking(payload: unknown, key: string): string | undefined {
  const pattern = new RegExp(`[?&]${key}=([^&#\\s"]+)`, "i");
  let fromUrl: string | undefined;

  function visit(value: unknown, depth: number): string | undefined {
    if (depth > 7 || !value || typeof value !== "object") return undefined;
    const entries = Array.isArray(value)
      ? value.map((item, index) => [String(index), item] as const)
      : Object.entries(value as Rec);
    for (const [entryKey, nested] of entries) {
      if (typeof nested === "string") {
        if (entryKey.toLowerCase() === key && nested.trim()) return nested.trim();
        if (!fromUrl) {
          const match = nested.match(pattern);
          if (match?.[1]) {
            try {
              fromUrl = decodeURIComponent(match[1]);
            } catch {
              fromUrl = match[1];
            }
          }
        }
      } else if (nested && typeof nested === "object") {
        const found = visit(nested, depth + 1);
        if (found) return found;
      }
    }
    return undefined;
  }

  return visit(payload, 0) ?? fromUrl;
}

export type GhlBookingEvent = {
  action: "booked" | "cancelled";
  bookingType: BookingType;
  /** `ghl:<appointmentId>` */
  eventId?: string;
  email?: string;
  name?: string;
  phone?: string;
  location?: string;
  timezone: string;
  bookingToken?: string;
  clientRef?: string;
  slot?: IclosedBookingSlot;
};

export type GhlParseResult =
  | { kind: "event"; event: GhlBookingEvent }
  | { kind: "ignored"; reason: "no_calendar" | "unknown_calendar" | "status" }
  | { kind: "invalid"; reason: "not_an_object" | "missing_start_time" };

export function parseGhlWebhook(payload: unknown): GhlParseResult {
  const root = rec(payload);
  if (!root) return { kind: "invalid", reason: "not_an_object" };
  const calendar = rec(root["calendar"]);
  if (!calendar) return { kind: "ignored", reason: "no_calendar" };

  const bookingType = ghlBookingTypeFrom(calendar);
  if (!bookingType) return { kind: "ignored", reason: "unknown_calendar" };

  const status = ghlStatusFrom(calendar);
  if (status === "ignored") return { kind: "ignored", reason: "status" };

  const rawTz = text(calendar["selectedTimezone"], 64);
  const timezone = rawTz && /^[A-Za-z_+\-/0-9]{1,64}$/.test(rawTz) ? rawTz : "Europe/Paris";

  const appointmentId = text(calendar["appointmentId"], 180);
  const rawEmail = text(root["email"], 255)?.toLowerCase();
  const email = rawEmail && z.string().email().safeParse(rawEmail).success ? rawEmail : undefined;
  const joined = [text(root["first_name"], 100), text(root["last_name"], 100)]
    .filter(Boolean)
    .join(" ");
  const name = text(root["full_name"], 200) ?? text(joined, 200);
  const phone = text(root["phone"], 50);
  const location = text(calendar["address"], 500);
  const bookingToken = text(findTracking(root, "utm_booking_token"), 2000);
  const rawClientRef = findTracking(root, "utm_client_ref");
  const clientRef =
    rawClientRef && z.string().uuid().safeParse(rawClientRef).success ? rawClientRef : undefined;

  const event: GhlBookingEvent = {
    action: status,
    bookingType,
    timezone,
    ...(appointmentId ? { eventId: `${GHL_EVENT_PREFIX}${appointmentId}` } : {}),
    ...(email ? { email } : {}),
    ...(name ? { name } : {}),
    ...(phone ? { phone } : {}),
    ...(location ? { location } : {}),
    ...(bookingToken ? { bookingToken } : {}),
    ...(clientRef ? { clientRef } : {}),
  };

  if (status === "booked") {
    const slot = ghlSlot(calendar["startTime"], timezone);
    if (!slot) return { kind: "invalid", reason: "missing_start_time" };
    event.slot = slot;
  }
  return { kind: "event", event };
}
