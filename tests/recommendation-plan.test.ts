import { describe, expect, test } from "vitest";
import { computeRecommendation, computeVolumes, PLAN_PRICES, RECOVERY_RATE, RENTABILITY_MULTIPLIER, ineligibleText } from "@/lib/recommendation";
import type { DiagnosticState } from "@/lib/lucie-store";

const s = (p: Partial<DiagnosticState>) =>
  ({
    employees: 2,
    callsPerWeek: 50,
    missedCalls: 15,
    averageBasket: 180,
    conversionRate: 30,
    channels: ["google-ads"],
    ...p,
  }) as DiagnosticState;

describe("plan recommendation (spec Spark Media)", () => {
  test("2 appels manqués, panier 100 € : non éligible, aucune formule", () => {
    const r = computeRecommendation(s({ callsPerWeek: 15, missedCalls: 2, averageBasket: 100 }), 0);
    expect(r.tier).toBe("refuse");
    expect(r.plan).toBeNull();
  });
  test("pertes < 300 €/mois : non éligible", () => {
    expect(computeVolumes(s({ missedCalls: 5, averageBasket: 20 })).isEligible).toBe(false);
  });
  test("15 manqués, 2 collaborateurs : Essentiel", () => {
    expect(computeRecommendation(s({}), 0).plan).toBe("essential");
  });
  test("55 manqués, 5 collaborateurs : 476 min et Pro", () => {
    const st = s({ callsPerWeek: 200, missedCalls: 55, employees: 5 });
    expect(computeVolumes(st).minutesEstimeesDebordement).toBe(476);
    expect(computeRecommendation(st, 0).plan).toBe("pro");
  });
  test("120 manqués : Premium", () => {
    expect(computeRecommendation(s({ callsPerWeek: 500, missedCalls: 120 }), 0).plan).toBe("premium");
  });
  test("15 collaborateurs : Premium", () => {
    expect(computeRecommendation(s({ employees: 15 }), 0).plan).toBe("premium");
  });

  test("les prix et coefficients de rentabilité respectent la règle Spark Media", () => {
    expect(PLAN_PRICES).toEqual({ essential: 149, pro: 299, premium: 990 });
    expect(RECOVERY_RATE).toBe(0.75);
    expect(RENTABILITY_MULTIPLIER).toBe(2.5);
  });
  test("4 manqués, panier 45 €, conversion 50 % : 287 € récupérés, refus", () => {
    const state = s({ missedCalls: 4, averageBasket: 45, conversionRate: 50 });
    const volumes = computeVolumes(state);
    const rec = computeRecommendation(state, volumes.pertesMensuelles);
    expect(volumes.gainsRecuperesMois).toBe(287);
    expect(volumes.isEligible).toBe(false);
    expect(rec.tier).toBe("refuse");
    expect(rec.plan).toBeNull();
    expect(rec.rentabilityMultiple).toBe(0);
    expect(rec.planReason).toBe(ineligibleText(287));
  });
  test("7 manqués, panier 45 €, conversion 50 %, 1 salarié : Essential à 3,4 fois", () => {
    const state = s({ missedCalls: 7, averageBasket: 45, conversionRate: 50, employees: 1 });
    const volumes = computeVolumes(state);
    const rec = computeRecommendation(state, volumes.pertesMensuelles);
    expect(volumes.gainsRecuperesMois).toBe(506);
    expect(rec.plan).toBe("essential");
    expect(rec.rentabilityMultiple).toBe(3.4);
    expect(rec.estimatedMonthlyRoi).toBe(506);
  });
  test("55 manqués, 5 collaborateurs, panier 20 €, conversion 30 % : Pro rentable", () => {
    const state = s({ missedCalls: 55, employees: 5, averageBasket: 20, conversionRate: 30 });
    const volumes = computeVolumes(state);
    const rec = computeRecommendation(state, volumes.pertesMensuelles);
    expect(volumes.gainsRecuperesMois).toBe(1071);
    expect(rec.plan).toBe("pro");
    expect(rec.rentabilityMultiple).toBe(3.6);
  });
  test("55 manqués, 5 collaborateurs, panier 10 €, conversion 30 % : descend à Essential", () => {
    const state = s({ missedCalls: 55, employees: 5, averageBasket: 10, conversionRate: 30 });
    const volumes = computeVolumes(state);
    const rec = computeRecommendation(state, volumes.pertesMensuelles);
    expect(volumes.gainsRecuperesMois).toBe(536);
    expect(rec.plan).toBe("essential");
    expect(rec.rentabilityMultiple).toBe(3.6);
  });
  test("Premium descend à Pro si ses gains ne couvrent pas 2,5 fois Premium", () => {
    const state = s({ missedCalls: 55, employees: 15, averageBasket: 20, conversionRate: 30 });
    const rec = computeRecommendation(state, 1428);
    expect(rec.plan).toBe("pro");
    expect(rec.rentabilityMultiple).toBe(3.6);
  });
  test("Premium descend jusqu'à Essential si Pro n'est pas rentable non plus", () => {
    const state = s({ missedCalls: 55, employees: 15, averageBasket: 10, conversionRate: 30 });
    expect(computeRecommendation(state, 714).plan).toBe("essential");
  });
  test("le seuil Essential est inclusif, sans minimum d'appels manqués", () => {
    const atThreshold = s({ missedCalls: 4, averageBasket: 29.22, conversionRate: 100 });
    const belowThreshold = s({ missedCalls: 4, averageBasket: 29.19, conversionRate: 100 });
    expect(computeVolumes(atThreshold).gainsRecuperesMois).toBe(373);
    expect(computeRecommendation(atThreshold, 497).plan).toBe("essential");
    expect(computeVolumes(belowThreshold).gainsRecuperesMois).toBe(372);
    expect(computeRecommendation(belowThreshold, 496).plan).toBeNull();
  });
});
