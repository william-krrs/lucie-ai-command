import { describe, expect, it } from "vitest";
import { INCLUDED_MINUTES, OVERAGE_RATE_CENTS, overageLabel } from "@/lib/offer-terms";

describe("minutes des offres Lucie", () => {
  it("Essentiel inclut 300 minutes", () => expect(INCLUDED_MINUTES.essential).toBe(300));
  it("Pro inclut 800 minutes", () => expect(INCLUDED_MINUTES.pro).toBe(800));
  it("Premium inclut 2 500 minutes", () => expect(INCLUDED_MINUTES.premium).toBe(2500));
  it("le dépassement Essentiel coûte 0,35 € par minute", () => {
    expect(OVERAGE_RATE_CENTS.essential).toBe(35);
    expect(overageLabel("essential")).toBe("Au-delà : 0,35 € par minute.");
  });
  it("le dépassement Pro coûte 0,35 € par minute", () => {
    expect(OVERAGE_RATE_CENTS.pro).toBe(35);
    expect(overageLabel("pro")).toBe("Au-delà : 0,35 € par minute.");
  });
  it("le dépassement Premium coûte 0,45 € par minute", () => {
    expect(OVERAGE_RATE_CENTS.premium).toBe(45);
    expect(overageLabel("premium")).toBe("Au-delà : 0,45 € par minute.");
  });
});