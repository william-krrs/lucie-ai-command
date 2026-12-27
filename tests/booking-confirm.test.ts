import { describe, expect, it } from "vitest";
import {
  accountContact,
  bookingConfirmRedirect,
  bookingTypeFromSearch,
  buildBookingConfirmMessage,
  buildBookingUrl,
  hasBookingConfirmFlag,
  readBookingConfirmMessage,
} from "../src/lib/booking-confirm";
import { BOOKING_URL, BOOKING_URL_SETUP } from "../src/lib/config";

const ORIGIN = "https://diagnostic.lucieassistant.fr";

describe("message de confirmation same-origin", () => {
  it("accepte le message de /rdv-confirme venant de la même origine", () => {
    const data = buildBookingConfirmMessage("setup_test");
    expect(data).toEqual({ source: "lucie-booking", bookingType: "setup_test" });
    expect(readBookingConfirmMessage({ origin: ORIGIN, data }, ORIGIN)).toBe("setup_test");
  });

  it("refuse une autre origine, même avec un message bien formé", () => {
    const data = buildBookingConfirmMessage("r2_demo");
    expect(readBookingConfirmMessage({ origin: "https://api.leadconnectorhq.com", data }, ORIGIN)).toBeNull();
    expect(readBookingConfirmMessage({ origin: `${ORIGIN}.evil.test`, data }, ORIGIN)).toBeNull();
    expect(readBookingConfirmMessage({ origin: "null", data }, ORIGIN)).toBeNull();
  });

  it("refuse une mauvaise source ou un type inconnu", () => {
    const read = (data: unknown) => readBookingConfirmMessage({ origin: ORIGIN, data }, ORIGIN);
    expect(read({ source: "autre", bookingType: "r2_demo" })).toBeNull();
    expect(read({ source: "lucie-booking", bookingType: "vip" })).toBeNull();
    expect(read({ source: "lucie-booking" })).toBeNull();
    expect(read("lucie-booking")).toBeNull();
    expect(read(null)).toBeNull();
  });
});

describe("page /rdv-confirme", () => {
  it("type validé, RDV Démo par défaut", () => {
    expect(bookingTypeFromSearch("setup_test")).toBe("setup_test");
    expect(bookingTypeFromSearch("n'importe quoi")).toBe("r2_demo");
    expect(bookingTypeFromSearch(undefined)).toBe("r2_demo");
  });

  it("redirections hors iframe, sans donnée personnelle", () => {
    expect(bookingConfirmRedirect("r2_demo")).toBe("/recommandation?rdv=confirme#rdv");
    expect(bookingConfirmRedirect("setup_test")).toBe("/rdv-test?rdv=confirme");
  });

  it("repère rdv=confirme dans l'URL", () => {
    expect(hasBookingConfirmFlag("?rdv=confirme")).toBe(true);
    expect(hasBookingConfirmFlag("?a=1&rdv=confirme")).toBe(true);
    expect(hasBookingConfirmFlag("?rdv=autre")).toBe(false);
    expect(hasBookingConfirmFlag("")).toBe(false);
  });
});

describe("URLs de l'agenda GHL", () => {
  it("adresses des deux agendas", () => {
    expect(BOOKING_URL).toBe("https://api.leadconnectorhq.com/widget/bookings/demo-lucie");
    expect(BOOKING_URL_SETUP).toBe("https://api.leadconnectorhq.com/widget/bookings/mise-en-service-lucie");
  });

  it("garde les paramètres utm_*, dont utm_booking_token", () => {
    const url = new URL(
      buildBookingUrl(BOOKING_URL, { bookingType: "r2_demo", token: "a.b.c", clientRef: "ref-1" }),
    );
    expect(url.origin + url.pathname).toBe(BOOKING_URL);
    expect(url.searchParams.get("utm_booking_token")).toBe("a.b.c");
    expect(url.searchParams.get("utm_client_ref")).toBe("ref-1");
    expect(url.searchParams.get("utm_source")).toBe("lucie-command-center");
    expect(url.searchParams.get("utm_medium")).toBe("r2_demo");
    for (const key of ["email", "first_name", "last_name", "phone"]) {
      expect(url.searchParams.has(key)).toBe(false);
    }
  });

  it("pré-remplit seulement ce que le compte connecté possède", () => {
    const { prefill, email, name } = accountContact({
      email: "Jean@Example.com",
      user_metadata: { full_name: "Jean Dupont Martin" },
    });
    expect(email).toBe("jean@example.com");
    expect(name).toBe("Jean Dupont Martin");
    const url = new URL(buildBookingUrl(BOOKING_URL_SETUP, { bookingType: "setup_test", prefill }));
    expect(url.searchParams.get("email")).toBe("jean@example.com");
    expect(url.searchParams.get("first_name")).toBe("Jean");
    expect(url.searchParams.get("last_name")).toBe("Dupont Martin");
    expect(url.searchParams.has("phone")).toBe(false);
    expect(url.searchParams.has("utm_booking_token")).toBe(false);
  });

  it("une session anonyme ne pré-remplit rien", () => {
    expect(accountContact({ is_anonymous: true, email: "" })).toEqual({ prefill: {} });
    expect(accountContact(null)).toEqual({ prefill: {} });
  });
});
