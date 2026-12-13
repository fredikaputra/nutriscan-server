import express from "express";
import request from "supertest";

const mocks = vi.hoisted(() => ({
  getdel: vi.fn(),
  set: vi.fn(),
}));

vi.mock("../lib/redis", () => ({
  redis: {
    getdel: mocks.getdel,
    set: mocks.set,
  },
}));

import { transferRouter } from "./transfer";

const app = express();
app.use(express.json({ limit: "512kb" }));
app.use("/api/transfer", transferRouter);

const bundle = {
  profile: {
    allergens: ["Peanuts"],
    dietaryRules: ["Vegan"],
    avoidIngredients: ["Palm oil"],
  },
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
      extraClientField: "preserved",
    },
  ],
};

describe("device transfer routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.set.mockResolvedValue("OK");
    mocks.getdel.mockResolvedValue(null);
  });

  it("exports a validated bundle with a six-digit code and ten-minute TTL", async () => {
    const response = await request(app).post("/api/transfer/export").send(bundle);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.code).toMatch(/^\d{6}$/);
    expect(response.body.data.expiresInSeconds).toBe(600);
    expect(mocks.set).toHaveBeenCalledWith(
      `transfer:${response.body.data.code}`,
      JSON.stringify(bundle),
      "EX",
      600,
      "NX",
    );
  });

  it("imports a transfer bundle once using atomic GETDEL", async () => {
    mocks.getdel.mockResolvedValueOnce(JSON.stringify(bundle)).mockResolvedValueOnce(null);

    const first = await request(app).post("/api/transfer/import").send({ code: "123456" });
    const second = await request(app).post("/api/transfer/import").send({ code: "123456" });

    expect(first.status).toBe(200);
    expect(first.body).toEqual({ success: true, data: bundle });
    expect(second.status).toBe(404);
    expect(second.body.error.code).toBe("TRANSFER_CODE_NOT_FOUND");
    expect(mocks.getdel).toHaveBeenCalledWith("transfer:123456");
  });

  it("returns structured validation errors for invalid transfer data", async () => {
    const invalidExport = await request(app)
      .post("/api/transfer/export")
      .send({ profile: {}, history: [] });
    const invalidImport = await request(app).post("/api/transfer/import").send({ code: "123" });

    expect(invalidExport.status).toBe(400);
    expect(invalidExport.body.error.code).toBe("INVALID_TRANSFER_BUNDLE");
    expect(invalidExport.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: ["profile", "allergens"] })]),
    );
    expect(invalidImport.status).toBe(400);
    expect(invalidImport.body.error.code).toBe("INVALID_TRANSFER_CODE");
  });

  it("rejects bundles above 256 KB without storing them", async () => {
    const oversizedBundle = {
      ...bundle,
      history: [
        {
          ...bundle.history[0],
          summary: "a".repeat(256 * 1024),
        },
      ],
    };

    const response = await request(app).post("/api/transfer/export").send(oversizedBundle);

    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe("TRANSFER_BUNDLE_TOO_LARGE");
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("returns the stored-transfer error when cached JSON is malformed", async () => {
    mocks.getdel.mockResolvedValue("not-json");

    const response = await request(app).post("/api/transfer/import").send({ code: "123456" });

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe("INVALID_STORED_TRANSFER_BUNDLE");
  });
});
