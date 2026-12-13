import express from "express";
import request from "supertest";

const mocks = vi.hoisted(() => ({
  analyzeNutrition: vi.fn(),
  checkIpRateLimit: vi.fn(),
  deleteCacheKey: vi.fn(),
  eventCreate: vi.fn(),
  getCachedJson: vi.fn(),
  getProductByBarcode: vi.fn(),
  productUpsert: vi.fn(),
  redisGetdel: vi.fn(),
  setCachedJson: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("../lib/gemini", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/gemini")>();
  return { ...actual, analyzeNutrition: mocks.analyzeNutrition };
});

vi.mock("../lib/openfoodfacts", () => ({
  getProductByBarcode: mocks.getProductByBarcode,
}));

vi.mock("../lib/prisma", () => ({
  prisma: {
    $transaction: mocks.transaction,
  },
}));

vi.mock("../lib/redis", () => ({
  checkIpRateLimit: mocks.checkIpRateLimit,
  deleteCacheKey: mocks.deleteCacheKey,
  getCachedJson: mocks.getCachedJson,
  redis: { getdel: mocks.redisGetdel },
  setCachedJson: mocks.setCachedJson,
}));

import { scansRouter } from "./scans";

const app = express();
app.use(express.json());
app.use("/api/scans", scansRouter);

const publicProduct = {
  barcode: "1234567890123",
  productName: "Example Oats",
  brand: "Example Foods",
  imageUrl: "https://images.example/oats.jpg",
  nutriScore: "A",
  ingredientsText: "Whole grain oats, sugar",
  allergensTags: ["en:peanuts"],
  additivesTags: ["en:e330"],
  hasIngredients: true,
};

const profile = {
  allergens: ["Peanuts"],
  dietaryRules: ["Vegan"],
  avoidIngredients: ["Palm oil"],
};

const verdict = {
  safetyVerdict: "CAUTION",
  healthScore: 76,
  flaggedIngredients: ["Kacang tanah"],
  additives: ["Pengatur keasaman (E330)"],
  healthierSwaps: ["Pilih camilan oat dengan kandungan natrium lebih rendah."],
  summary: "Periksa keterangan alergen pada kemasan sebelum dikonsumsi.",
};

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    scanJobId: "123e4567-e89b-42d3-a456-426614174000",
    sourceType: "BARCODE",
    barcode: publicProduct.barcode,
    productName: publicProduct.productName,
    brand: publicProduct.brand,
    imageUrl: publicProduct.imageUrl,
    nutriScore: publicProduct.nutriScore,
    ingredientsText: "Whole grain oats, sugar, salt",
    profile,
    productKey: publicProduct.barcode,
    verifiedProduct: publicProduct,
    ...overrides,
  };
}

describe("scan preparation and SSE routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.analyzeNutrition.mockResolvedValue(verdict);
    mocks.checkIpRateLimit.mockResolvedValue(true);
    mocks.deleteCacheKey.mockResolvedValue(true);
    mocks.getCachedJson.mockResolvedValue(null);
    mocks.getProductByBarcode.mockResolvedValue(publicProduct);
    mocks.productUpsert.mockResolvedValue({ id: "public-product-1" });
    mocks.redisGetdel.mockResolvedValue(null);
    mocks.setCachedJson.mockResolvedValue(true);
    mocks.eventCreate.mockResolvedValue({});
    mocks.transaction.mockImplementation(async (callback) =>
      callback({
        scannedProduct: { upsert: mocks.productUpsert },
        scanEvent: { create: mocks.eventCreate },
      }),
    );
  });

  it("validates and stores a prepared scan with a verified public product", async () => {
    const response = await request(app).post("/api/scans/prepare").send({
      sourceType: "BARCODE",
      barcode: publicProduct.barcode,
      ingredientsText: "Whole grain oats, sugar, salt",
      profile,
    });

    expect(response.status).toBe(202);
    expect(response.body.success).toBe(true);
    expect(response.body.data.scanJobId).toMatch(/^[0-9a-f-]{36}$/);
    expect(mocks.setCachedJson).toHaveBeenCalledWith(
      `scan:job:${response.body.data.scanJobId}`,
      expect.objectContaining({
        productName: publicProduct.productName,
        productKey: publicProduct.barcode,
        verifiedProduct: publicProduct,
      }),
      300,
    );
  });

  it("rejects ingredient text with fewer than five non-whitespace characters", async () => {
    const response = await request(app).post("/api/scans/prepare").send({
      sourceType: "MANUAL",
      productName: "Example",
      ingredientsText: "a b ",
      profile,
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_SCAN_REQUEST");
    expect(mocks.setCachedJson).not.toHaveBeenCalled();
  });

  it("serves cached verdicts without consuming the IP limit or calling Gemini", async () => {
    const job = makeJob();
    mocks.redisGetdel.mockResolvedValue(JSON.stringify(job));
    mocks.getCachedJson.mockResolvedValue(verdict);

    const response = await request(app).get(`/api/scans/stream/${job.scanJobId}`);

    expect(response.status).toBe(200);
    expect(response.text).toContain('event: step\ndata: {"step":"checking_cache"}');
    expect(response.text).toContain(`event: complete\ndata: ${JSON.stringify({ verdict })}`);
    expect(mocks.checkIpRateLimit).not.toHaveBeenCalled();
    expect(mocks.analyzeNutrition).not.toHaveBeenCalled();
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.deleteCacheKey).toHaveBeenCalledWith("community:trending");
  });

  it("emits a rate-limit error before calling Gemini on cache misses", async () => {
    const job = makeJob();
    mocks.redisGetdel.mockResolvedValue(JSON.stringify(job));
    mocks.checkIpRateLimit.mockResolvedValue(false);

    const response = await request(app).get(`/api/scans/stream/${job.scanJobId}`);

    expect(response.text).toContain("event: error");
    expect(response.text).toContain('"code":"RATE_LIMIT_EXCEEDED"');
    expect(mocks.checkIpRateLimit).toHaveBeenCalledWith(expect.any(String), 100, 600);
    expect(mocks.analyzeNutrition).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("streams analysis stages, caches the verdict, and records verified product metrics", async () => {
    const job = makeJob({ sourceType: "SEARCH" });
    mocks.redisGetdel.mockResolvedValue(JSON.stringify(job));

    const response = await request(app).get(`/api/scans/stream/${job.scanJobId}`);

    expect(response.text).toContain('event: step\ndata: {"step":"parsing_ingredients"}');
    expect(response.text).toContain('event: step\ndata: {"step":"checking_allergens"}');
    expect(response.text).toContain('event: step\ndata: {"step":"scoring_nutrition"}');
    expect(response.text).toContain("event: complete");
    expect(mocks.checkIpRateLimit).toHaveBeenCalledWith(expect.any(String), 100, 600);
    expect(mocks.analyzeNutrition).toHaveBeenCalledWith(
      expect.objectContaining({
        productName: publicProduct.productName,
        ingredientsText: job.ingredientsText,
        allergens: profile.allergens,
      }),
    );
    expect(mocks.setCachedJson).toHaveBeenCalledWith(
      expect.stringMatching(/^scan:verdict:[a-f0-9]{64}$/),
      verdict,
      86_400,
    );
    expect(mocks.productUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { barcode: publicProduct.barcode },
        update: expect.objectContaining({
          totalScans: { increment: 1 },
          cautionCount: { increment: 1 },
        }),
      }),
    );
    expect(mocks.eventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: "public-product-1",
        sourceType: "SEARCH",
        safetyVerdict: "CAUTION",
        flaggedAllergensJson: verdict.flaggedIngredients,
        flaggedAdditivesJson: verdict.additives,
      }),
    });
  });

  it("does not save community metrics for manual or OCR scans without a public product", async () => {
    const job = makeJob({
      sourceType: "OCR",
      barcode: undefined,
      productName: "Typed label",
      productKey: "slug:typed-label",
      verifiedProduct: null,
    });
    mocks.redisGetdel.mockResolvedValue(JSON.stringify(job));

    const response = await request(app).get(`/api/scans/stream/${job.scanJobId}`);

    expect(response.text).toContain("event: complete");
    expect(mocks.analyzeNutrition).toHaveBeenCalledOnce();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.deleteCacheKey).not.toHaveBeenCalled();
  });

  it("returns structured errors for invalid or expired scan jobs", async () => {
    const invalidId = await request(app).get("/api/scans/stream/not-a-uuid");
    expect(invalidId.status).toBe(400);
    expect(invalidId.body.error.code).toBe("INVALID_SCAN_JOB_ID");

    const expired = await request(app).get(
      "/api/scans/stream/123e4567-e89b-42d3-a456-426614174000",
    );
    expect(expired.status).toBe(404);
    expect(expired.body.error.code).toBe("SCAN_JOB_NOT_FOUND");
  });
});
