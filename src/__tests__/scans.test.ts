import request from "supertest";
import { hashScanInput, normalizeProductKey } from "../lib/hash";

const mocks = vi.hoisted(() => ({
  analyzeNutrition: vi.fn(),
  checkIpRateLimit: vi.fn(),
  deleteCacheKey: vi.fn(),
  eventCreate: vi.fn(),
  getCachedJson: vi.fn(),
  getProductByBarcode: vi.fn(),
  productUpsert: vi.fn(),
  redisGetdel: vi.fn(),
  redisSet: vi.fn(),
  searchProducts: vi.fn(),
  setCachedJson: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("../lib/gemini", () => ({
  analyzeNutrition: mocks.analyzeNutrition,
  GeminiRateLimitError: class GeminiRateLimitError extends Error {
    readonly status = 429;
  },
  nutritionAnalysisSchema: {
    safeParse: (value: unknown) => ({ success: true, data: value }),
  },
}));

vi.mock("../lib/openfoodfacts", () => ({
  getProductByBarcode: mocks.getProductByBarcode,
  searchProducts: mocks.searchProducts,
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
  redis: {
    getdel: mocks.redisGetdel,
    set: mocks.redisSet,
  },
  setCachedJson: mocks.setCachedJson,
}));

const { app } = await import("../app");

const verifiedProduct = {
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

const transferBundle = {
  profile,
  history: [
    {
      id: "history-1",
      barcode: null,
      productName: "Example Oats",
      brand: null,
      imageUrl: null,
      sourceType: "OCR",
      safetyVerdict: "CAUTION",
      healthScore: 76,
      flaggedIngredients: ["Kacang tanah"],
      additives: [],
      healthierSwaps: [],
      summary: "Periksa label produk.",
      scannedAt: "2026-12-13T00:00:00.000Z",
    },
  ],
};

function makeScanJob(overrides: Record<string, unknown> = {}) {
  return {
    scanJobId: "123e4567-e89b-42d3-a456-426614174000",
    sourceType: "BARCODE",
    barcode: verifiedProduct.barcode,
    productName: verifiedProduct.productName,
    brand: verifiedProduct.brand,
    imageUrl: verifiedProduct.imageUrl,
    nutriScore: verifiedProduct.nutriScore,
    ingredientsText: "Whole grain oats, sugar, salt",
    profile,
    productKey: verifiedProduct.barcode,
    verifiedProduct,
    ...overrides,
  };
}

describe("product lookup, scans, and device transfer routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.analyzeNutrition.mockResolvedValue(verdict);
    mocks.checkIpRateLimit.mockResolvedValue(true);
    mocks.deleteCacheKey.mockResolvedValue(true);
    mocks.getCachedJson.mockResolvedValue(null);
    mocks.getProductByBarcode.mockResolvedValue(null);
    mocks.productUpsert.mockResolvedValue({ id: "public-product-1" });
    mocks.redisGetdel.mockResolvedValue(null);
    mocks.redisSet.mockResolvedValue("OK");
    mocks.searchProducts.mockResolvedValue([]);
    mocks.setCachedJson.mockResolvedValue(true);
    mocks.eventCreate.mockResolvedValue({});
    mocks.transaction.mockImplementation(async (callback) =>
      callback({
        scannedProduct: { upsert: mocks.productUpsert },
        scanEvent: { create: mocks.eventCreate },
      }),
    );
  });

  it("returns verified barcode products even when ingredients are missing", async () => {
    mocks.getProductByBarcode.mockResolvedValue({
      ...verifiedProduct,
      ingredientsText: "",
      hasIngredients: false,
    });

    const response = await request(app).get("/api/products/barcode/1234567890123");

    expect(response.status).toBe(200);
    expect(response.body.data.hasIngredients).toBe(false);
    expect(response.body.data.barcode).toBe(verifiedProduct.barcode);
  });

  it("shows a clear message when the barcode is invalid", async () => {
    const response = await request(app).get("/api/products/barcode/not-a-barcode");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "INVALID_BARCODE",
        message: "Expected a barcode containing 8 to 14 digits.",
      },
    });
    expect(mocks.getProductByBarcode).not.toHaveBeenCalled();
  });

  it("returns a friendly 404 for an unknown barcode and normalizes search requests", async () => {
    const missing = await request(app).get("/api/products/barcode/1234567890123");
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("PRODUCT_NOT_FOUND");

    const emptySearch = await request(app).get("/api/products/search");
    expect(emptySearch.status).toBe(400);
    expect(emptySearch.body.error.code).toBe("SEARCH_QUERY_REQUIRED");

    mocks.searchProducts.mockResolvedValue([verifiedProduct]);
    const found = await request(app).get("/api/products/search?q=oats");
    expect(found.status).toBe(200);
    expect(found.body).toEqual({ success: true, data: [verifiedProduct] });
    expect(mocks.searchProducts).toHaveBeenCalledWith("oats");
  });

  it("normalizes product keys and scan hashes across spacing, case, and profile order", () => {
    expect(normalizeProductKey(null, "Indomie Goreng")).toBe("slug:indomie-goreng");
    expect(normalizeProductKey(null, "indomie goreng  ")).toBe("slug:indomie-goreng");
    expect(normalizeProductKey("123 456", "Example")).toBe("123456");
    expect(
      hashScanInput("OATS   AND Sugar", {
        allergens: ["Peanuts", "Dairy"],
        dietaryRules: ["Vegan"],
        avoidIngredients: [],
      }),
    ).toBe(
      hashScanInput(" oats and sugar ", {
        allergens: ["Dairy", "peanuts"],
        dietaryRules: ["vegan"],
        avoidIngredients: [],
      }),
    );
  });

  it("validates and stores a prepared scan job with its public product identity", async () => {
    mocks.getProductByBarcode.mockResolvedValue(verifiedProduct);

    const response = await request(app).post("/api/scans/prepare").send({
      sourceType: "BARCODE",
      barcode: verifiedProduct.barcode,
      ingredientsText: "Whole grain oats, sugar, salt",
      profile,
    });

    expect(response.status).toBe(202);
    expect(response.body.data.scanJobId).toMatch(/^[0-9a-f-]{36}$/);
    expect(mocks.setCachedJson).toHaveBeenCalledWith(
      `scan:job:${response.body.data.scanJobId}`,
      expect.objectContaining({
        productName: verifiedProduct.productName,
        productKey: verifiedProduct.barcode,
        verifiedProduct,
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
    expect(mocks.setCachedJson).not.toHaveBeenCalled();
  });

  it("serves cached verdicts without consuming the IP limit or calling Gemini", async () => {
    const job = makeScanJob();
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

  it("enforces the 100-per-10-minute rate limit on cache misses before Gemini", async () => {
    const job = makeScanJob();
    mocks.redisGetdel.mockResolvedValue(JSON.stringify(job));
    mocks.checkIpRateLimit.mockResolvedValue(false);

    const response = await request(app).get(`/api/scans/stream/${job.scanJobId}`);

    expect(response.text).toContain("event: error");
    expect(response.text).toContain('"code":"RATE_LIMIT_EXCEEDED"');
    expect(mocks.checkIpRateLimit).toHaveBeenCalledWith(expect.any(String), 100, 600);
    expect(mocks.analyzeNutrition).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("analyzes cache misses and updates metrics only for verified public products", async () => {
    const job = makeScanJob({ sourceType: "SEARCH" });
    mocks.redisGetdel.mockResolvedValue(JSON.stringify(job));

    const response = await request(app).get(`/api/scans/stream/${job.scanJobId}`);

    expect(response.text).toContain('event: step\ndata: {"step":"parsing_ingredients"}');
    expect(response.text).toContain('event: step\ndata: {"step":"checking_allergens"}');
    expect(response.text).toContain('event: step\ndata: {"step":"scoring_nutrition"}');
    expect(response.text).toContain("event: complete");
    expect(mocks.checkIpRateLimit).toHaveBeenCalledWith(expect.any(String), 100, 600);
    expect(mocks.analyzeNutrition).toHaveBeenCalledWith(
      expect.objectContaining({
        productName: verifiedProduct.productName,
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
        where: { barcode: verifiedProduct.barcode },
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

  it("skips community metrics for scans without a verified public product", async () => {
    const job = makeScanJob({
      sourceType: "OCR",
      barcode: undefined,
      productName: "Tulisan label",
      productKey: "slug:tulisan-label",
      verifiedProduct: null,
    });
    mocks.redisGetdel.mockResolvedValue(JSON.stringify(job));

    const response = await request(app).get(`/api/scans/stream/${job.scanJobId}`);

    expect(response.text).toContain("event: complete");
    expect(mocks.analyzeNutrition).toHaveBeenCalledOnce();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.deleteCacheKey).not.toHaveBeenCalled();
  });

  it("exports a bounded bundle and imports it exactly once with GETDEL", async () => {
    const exported = await request(app).post("/api/transfer/export").send(transferBundle);

    expect(exported.status).toBe(200);
    expect(exported.body.data.code).toMatch(/^\d{6}$/);
    expect(exported.body.data.expiresInSeconds).toBe(600);
    expect(mocks.redisSet).toHaveBeenCalledWith(
      `transfer:${exported.body.data.code}`,
      JSON.stringify(transferBundle),
      "EX",
      600,
      "NX",
    );

    mocks.redisGetdel
      .mockResolvedValueOnce(JSON.stringify(transferBundle))
      .mockResolvedValueOnce(null);
    const imported = await request(app)
      .post("/api/transfer/import")
      .send({ code: exported.body.data.code });
    const reused = await request(app)
      .post("/api/transfer/import")
      .send({ code: exported.body.data.code });

    expect(imported.status).toBe(200);
    expect(imported.body).toEqual({ success: true, data: transferBundle });
    expect(reused.status).toBe(404);
    expect(mocks.redisGetdel).toHaveBeenCalledWith(`transfer:${exported.body.data.code}`);
  });

  it("rejects transfer bundles larger than 256 KB", async () => {
    const oversizedBundle = {
      ...transferBundle,
      history: [
        {
          ...transferBundle.history[0],
          summary: "a".repeat(256 * 1024),
        },
      ],
    };

    const response = await request(app).post("/api/transfer/export").send(oversizedBundle);

    expect(response.status).toBe(413);
    expect(mocks.redisSet).not.toHaveBeenCalled();
  });

  it("returns 413 when the JSON body exceeds the parser limit", async () => {
    const oversizedBody = JSON.stringify({
      ...transferBundle,
      history: [
        {
          ...transferBundle.history[0],
          summary: "a".repeat(520 * 1024),
        },
      ],
    });

    const response = await request(app)
      .post("/api/transfer/export")
      .set("Content-Type", "application/json")
      .send(oversizedBody);

    expect(response.status).toBe(413);
    expect(mocks.redisSet).not.toHaveBeenCalled();
  });
});
