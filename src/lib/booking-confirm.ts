import { DEFAULT_BOOKING_TYPE, isBookingType, type BookingType } from "@/lib/booking-types";

/**
 * Retour de l'agenda HighLevel (LeadConnector) après une réservation.
 *
 * L'agenda redirige son iframe vers `/rdv-confirme?type=…` (même origine que
 * le site). Cette page prévient la page parente par `postMessage` ; la page
 * parente ouvre alors le panneau où la personne confirme la date et l'heure.
 * Aucune donnée personnelle ne transite par ce message ni par l'URL de retour.
 */
export const BOOKING_CONFIRM_SOURCE = "lucie-booking";
export const BOOKING_CONFIRM_PARAM = "rdv";
export const BOOKING_CONFIRM_VALUE = "confirme";

export type BookingConfirmMessage = {
  source: typeof BOOKING_CONFIRM_SOURCE;
  bookingType: BookingType;
};

/** Type demandé dans `?type=…`, RDV Démo par défaut. */
export function bookingTypeFromSearch(value: unknown): BookingType {
  return isBookingType(value) ? value : DEFAULT_BOOKING_TYPE;
}

export function buildBookingConfirmMessage(bookingType: BookingType): BookingConfirmMessage {
  return { source: BOOKING_CONFIRM_SOURCE, bookingType };
}

/**
 * Valide un message reçu par la page parente : même origine stricte, source
 * attendue et type de rendez-vous connu. Renvoie le type, sinon null.
 */
export function readBookingConfirmMessage(
  event: { origin: string; data: unknown },
  expectedOrigin: string,
): BookingType | null {
  if (!expectedOrigin || event.origin !== expectedOrigin) return null;
  const data = event.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (record["source"] !== BOOKING_CONFIRM_SOURCE) return null;
  const bookingType = record["bookingType"];
  return isBookingType(bookingType) ? bookingType : null;
}

/** Page vers laquelle renvoyer quand `/rdv-confirme` s'ouvre hors iframe. */
export function bookingConfirmRedirect(bookingType: BookingType): string {
  const flag = `${BOOKING_CONFIRM_PARAM}=${BOOKING_CONFIRM_VALUE}`;
  return bookingType === "setup_test" ? `/rdv-test?${flag}` : `/recommandation?${flag}#rdv`;
}

/** true si l'URL de la page porte `rdv=confirme`. */
export function hasBookingConfirmFlag(search: string): boolean {
  return new URLSearchParams(search).get(BOOKING_CONFIRM_PARAM) === BOOKING_CONFIRM_VALUE;
}

export type BookingPrefill = {
  email?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
};

type AccountLike = {
  email?: string | null | undefined;
  phone?: string | null | undefined;
  is_anonymous?: boolean | undefined;
  user_metadata?: Record<string, unknown> | null | undefined;
};

function clean(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Coordonnées du compte connecté utilisables pour pré-remplir l'agenda.
 * Une session anonyme (sans e-mail) ne fournit rien.
 */
export function accountContact(user: AccountLike | null | undefined): {
  email?: string;
  name?: string;
  prefill: BookingPrefill;
} {
  if (!user || user.is_anonymous === true) return { prefill: {} };
  const meta = user.user_metadata ?? {};
  const email = clean(user.email)?.toLowerCase();
  const fullName = clean(meta["full_name"]) ?? clean(meta["name"]);
  let firstName = clean(meta["first_name"]) ?? clean(meta["given_name"]);
  let lastName = clean(meta["last_name"]) ?? clean(meta["family_name"]);
  if (!firstName && !lastName && fullName) {
    const [first, ...rest] = fullName.split(/\s+/);
    firstName = first;
    lastName = rest.length > 0 ? rest.join(" ") : undefined;
  }
  const phone = clean(user.phone) ?? clean(meta["phone"]);
  const name = fullName ?? clean([firstName, lastName].filter(Boolean).join(" "));
  const prefill: BookingPrefill = {};
  if (email) prefill.email = email;
  if (firstName) prefill.firstName = firstName;
  if (lastName) prefill.lastName = lastName;
  if (phone) prefill.phone = phone;
  return { ...(email ? { email } : {}), ...(name ? { name } : {}), prefill };
}

/**
 * URL de l'agenda : paramètres de suivi `utm_*` (dont le token signé
 * `utm_booking_token` quand il existe) et pré-remplissage facultatif.
 */
export function buildBookingUrl(
  baseUrl: string,
  options: {
    bookingType: BookingType;
    token?: string | undefined;
    clientRef?: string | undefined;
    prefill?: BookingPrefill | undefined;
  },
): string {
  const next = new URL(baseUrl);
  if (options.token) next.searchParams.set("utm_booking_token", options.token);
  if (options.clientRef) next.searchParams.set("utm_client_ref", options.clientRef);
  next.searchParams.set("utm_source", "lucie-command-center");
  next.searchParams.set("utm_medium", options.bookingType);
  const prefill = options.prefill ?? {};
  if (prefill.email) next.searchParams.set("email", prefill.email);
  if (prefill.firstName) next.searchParams.set("first_name", prefill.firstName);
  if (prefill.lastName) next.searchParams.set("last_name", prefill.lastName);
  if (prefill.phone) next.searchParams.set("phone", prefill.phone);
  return next.toString();
}
