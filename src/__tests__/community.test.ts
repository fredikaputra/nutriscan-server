import request from "supertest";

const originalDatabaseUrl = process.env.DATABASE_URL;
process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test?schema=public";
const [{ app }, { prisma }, { redis }] = await Promise.all([
  import("../app"),
  import("../lib/prisma"),
  import("../lib/redis"),
]);
if (originalDatabaseUrl === undefined) {
  delete process.env.DATABASE_URL;
} else {
  process.env.DATABASE_URL = originalDatabaseUrl;
}

describe("Express app and community trending endpoint", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports API health", async () => {
    const response = await request(app).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: { status: "ok" } });
  });

  it("aggregates trending products and recent flags, then caches the response", async () => {
    const productRows = [
      {
        id: "product-1",
        barcode: "1234567890123",
        productName: "Example Oats",
        brand: "Example",
        imageUrl: null,
        nutriScore: "A",
        latestHealthScore: 90,
        totalScans: 12,
        safeCount: 8,
        cautionCount: 3,
        avoidCount: 1,
      },
    ];
    vi.spyOn(redis, "get").mockResolvedValue(null);
    const cacheWrite = vi.spyOn(redis, "set").mockResolvedValue("OK");
    const productQuery = vi
      .spyOn(prisma.scannedProduct, "findMany")
      .mockResolvedValue(productRows as never);
    vi.spyOn(prisma.scanEvent, "findMany").mockResolvedValue([
      {
        flaggedAllergensJson: ["Peanuts", "Dairy"],
        flaggedAdditivesJson: ["E621 / MSG"],
      },
      {
        flaggedAllergensJson: ["Peanuts"],
        flaggedAdditivesJson: ["E621 / MSG", "E330"],
      },
    ] as never);

    const response = await request(app).get("/api/community/trending");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: {
        mostScannedProducts: productRows,
        highestHealthScorePicks: productRows,
        mostFlaggedProducts: productRows,
        topFlaggedAllergens: [
          { name: "Peanuts", count: 2 },
          { name: "Dairy", count: 1 },
        ],
        topFlaggedAdditives: [
          { name: "E621 / MSG", count: 2 },
          { name: "E330", count: 1 },
        ],
      },
    });
    expect(productQuery).toHaveBeenCalledTimes(3);
    expect(cacheWrite).toHaveBeenCalledWith(
      "community:trending",
      JSON.stringify(response.body.data),
      "EX",
      60,
    );
    expect(prisma.scanEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdAt: { gte: expect.any(Date) } },
      }),
    );
  });

  it("serves a cached trending response without querying PostgreSQL", async () => {
    const cachedResponse = {
      mostScannedProducts: [],
      highestHealthScorePicks: [],
      mostFlaggedProducts: [],
      topFlaggedAllergens: [],
      topFlaggedAdditives: [],
    };
    vi.spyOn(redis, "get").mockResolvedValue(JSON.stringify(cachedResponse));
    const productQuery = vi.spyOn(prisma.scannedProduct, "findMany");
    const eventQuery = vi.spyOn(prisma.scanEvent, "findMany");

    const response = await request(app).get("/api/community/trending");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: cachedResponse });
    expect(productQuery).not.toHaveBeenCalled();
    expect(eventQuery).not.toHaveBeenCalled();
  });

  it("returns empty leaderboards when the database has no records", async () => {
    vi.spyOn(redis, "get").mockResolvedValue(null);
    vi.spyOn(redis, "set").mockResolvedValue("OK");
    vi.spyOn(prisma.scannedProduct, "findMany").mockResolvedValue([] as never);
    vi.spyOn(prisma.scanEvent, "findMany").mockResolvedValue([] as never);

    const response = await request(app).get("/api/community/trending");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: {
        mostScannedProducts: [],
        highestHealthScorePicks: [],
        mostFlaggedProducts: [],
        topFlaggedAllergens: [],
        topFlaggedAdditives: [],
      },
    });
  });

  it("returns a generic error response when a database query fails", async () => {
    vi.spyOn(redis, "get").mockResolvedValue(null);
    vi.spyOn(prisma.scannedProduct, "findMany").mockRejectedValue(
      new Error("database unavailable"),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await request(app).get("/api/community/trending");

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected server error occurred.",
      },
    });
    expect(console.error).toHaveBeenCalledOnce();
  });
});
