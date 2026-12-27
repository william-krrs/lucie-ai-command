import { describe, it, expect } from "vitest";
import { bookingTypeFromIclosedSlug } from "../src/lib/booking-types";
import { BOOKING_URL, BOOKING_URL_DIAGNOSTIC, BOOKING_URL_SETUP } from "../src/lib/config";
import { bookingTimeFieldsFromCallBooked } from "../src/lib/iclosed-booking-time";

describe("setup_test", () => {
  it("url", () => expect(BOOKING_URL_SETUP).toBe("https://api.leadconnectorhq.com/widget/bookings/mise-en-service-lucie"));
  it("url démo", () => expect(BOOKING_URL).toBe("https://api.leadconnectorhq.com/widget/bookings/demo-lucie"));
  it("url diagnostic", () => expect(BOOKING_URL_DIAGNOSTIC).toBe("https://go.lucieassistant.fr/rdv"));
  it("slug", () => {
    expect(bookingTypeFromIclosedSlug("setup-test-lucie")).toBe("setup_test");
    expect(bookingTypeFromIclosedSlug("demo-lucie")).toBe("r2_demo");
  });
  it("tz", () => {
    const f = bookingTimeFieldsFromCallBooked(
      { event: { start_time: "2026-09-10T09:00:00Z" } }, "2026-09-10T09:00:00Z", "Europe/Paris");
    expect(f?.meeting_time).toBe("09:00");
    expect(new Date(f!.meeting_at as string).toISOString()).toBe("2026-09-10T07:00:00.000Z");
  });
});
