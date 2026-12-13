import { SafetyVerdict, ScanSourceType } from "../../src/generated/prisma/enums";
import { buildSeedScanEvents, seedProducts } from "../seed";

describe("community analytics seed data", () => {
  it("keeps product scores in range and verdict totals consistent", () => {
    for (const product of seedProducts) {
      expect(product.latestHealthScore).toBeGreaterThanOrEqual(0);
      expect(product.latestHealthScore).toBeLessThanOrEqual(100);
      expect(product.safeCount + product.cautionCount + product.avoidCount).toBe(
        product.totalScans,
      );

      const events = buildSeedScanEvents(product);
      expect(events).toHaveLength(product.totalScans);
      expect(new Set(events.map((event) => event.id)).size).toBe(events.length);

      for (const event of events) {
        expect(event.id).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        expect(Object.values(ScanSourceType)).toContain(event.sourceType);
        expect(Object.values(SafetyVerdict)).toContain(event.safetyVerdict);
        expect(event.healthScore).toBeGreaterThanOrEqual(0);
        expect(event.healthScore).toBeLessThanOrEqual(100);
      }
    }
  });

  it("builds stable event IDs for repeatable upserts", () => {
    const product = seedProducts[0];

    expect(buildSeedScanEvents(product)).toEqual(buildSeedScanEvents(product));
  });
});
