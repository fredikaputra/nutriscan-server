import {
  checkIpRateLimit,
  consumeCachedJson,
  deleteCacheKey,
  getCachedJson,
  redis,
  setCachedJson,
} from "../lib/redis";

const originalDatabaseUrl = process.env.DATABASE_URL;
process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/test?schema=public";
const prismaModule = await import("../lib/prisma");
if (originalDatabaseUrl === undefined) {
  delete process.env.DATABASE_URL;
} else {
  process.env.DATABASE_URL = originalDatabaseUrl;
}

describe("database and Redis clients", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reuses Prisma and Redis singleton instances", async () => {
    const originalPrisma = prismaModule.prisma;
    const originalRedis = redis;
    vi.resetModules();

    const [reloadedPrisma, reloadedRedis] = await Promise.all([
      import("../lib/prisma"),
      import("../lib/redis"),
    ]);

    expect(reloadedPrisma.prisma).toBe(originalPrisma);
    expect(reloadedRedis.redis).toBe(originalRedis);
  });

  it("consumes cached JSON atomically once", async () => {
    const getdel = vi
      .spyOn(redis, "getdel")
      .mockResolvedValueOnce(JSON.stringify({ profile: "private" }))
      .mockResolvedValueOnce(null);

    expect(await consumeCachedJson("transfer:123456")).toEqual({
      profile: "private",
    });
    expect(await consumeCachedJson("transfer:123456")).toBeNull();
    expect(getdel).toHaveBeenCalledTimes(2);
  });

  it("enforces the default 100 requests per ten-minute IP limit", async () => {
    let count = 0;
    const evaluate = vi.spyOn(redis, "eval").mockImplementation(async () => ++count);

    const allowed = await Promise.all(
      Array.from({ length: 101 }, () => checkIpRateLimit("192.0.2.10")),
    );

    expect(allowed.filter(Boolean)).toHaveLength(100);
    expect(allowed.at(-1)).toBe(false);
    expect(evaluate).toHaveBeenCalledTimes(101);
    expect(evaluate.mock.calls[0][2]).toBe("ratelimit:ai:ip:192.0.2.10");
    expect(evaluate.mock.calls[0][3]).toBe(600);
  });

  it("gracefully falls back when Redis is unavailable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(redis, "get").mockRejectedValue(new Error("offline"));
    vi.spyOn(redis, "getdel").mockRejectedValue(new Error("offline"));
    vi.spyOn(redis, "set").mockRejectedValue(new Error("offline"));
    vi.spyOn(redis, "del").mockRejectedValue(new Error("offline"));
    vi.spyOn(redis, "eval").mockRejectedValue(new Error("offline"));

    expect(await getCachedJson("cache:key")).toBeNull();
    expect(await consumeCachedJson("transfer:123456")).toBeNull();
    expect(await setCachedJson("cache:key", { value: 1 }, 60)).toBe(false);
    expect(await deleteCacheKey("cache:key")).toBe(false);
    expect(await checkIpRateLimit("192.0.2.10")).toBe(true);
    expect(console.warn).toHaveBeenCalledTimes(5);
  });
});
