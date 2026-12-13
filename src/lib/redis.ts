import Redis from "ioredis";

const globalForRedis = globalThis as typeof globalThis & {
  redis?: Redis;
};

export const redis =
  globalForRedis.redis ??
  new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", {
    lazyConnect: true,
    connectTimeout: 1000,
    maxRetriesPerRequest: 1,
    retryStrategy: (attempt) => Math.min(attempt * 100, 1000),
  });

if (process.env.NODE_ENV !== "production") {
  globalForRedis.redis = redis;
}

function warnRedisFailure(operation: string, error: unknown): void {
  console.warn(`Redis ${operation} failed; continuing without cache.`, error);
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  let value: string | null;

  try {
    value = await redis.get(key);
  } catch (error) {
    warnRedisFailure("read", error);
    return null;
  }

  return value === null ? null : (JSON.parse(value) as T);
}

export async function setCachedJson<T>(
  key: string,
  value: T,
  ttlSeconds: number,
): Promise<boolean> {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new RangeError("ttlSeconds must be a positive integer.");
  }

  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError("Cache value must be JSON serializable.");
  }

  try {
    await redis.set(key, serialized, "EX", ttlSeconds);
    return true;
  } catch (error) {
    warnRedisFailure("write", error);
    return false;
  }
}

export async function deleteCacheKey(key: string): Promise<boolean> {
  try {
    await redis.del(key);
    return true;
  } catch (error) {
    warnRedisFailure("delete", error);
    return false;
  }
}

export async function consumeCachedJson<T>(key: string): Promise<T | null> {
  let value: string | null;

  try {
    value = await redis.getdel(key);
  } catch (error) {
    warnRedisFailure("consume", error);
    return null;
  }

  return value === null ? null : (JSON.parse(value) as T);
}

const RATE_LIMIT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return count
`;

export async function checkIpRateLimit(
  ip: string,
  maxRequests = 100,
  windowSeconds = 600,
): Promise<boolean> {
  if (!ip.trim()) {
    throw new TypeError("ip must be a non-empty string.");
  }
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new RangeError("maxRequests must be a positive integer.");
  }
  if (!Number.isInteger(windowSeconds) || windowSeconds < 1) {
    throw new RangeError("windowSeconds must be a positive integer.");
  }

  try {
    const count = await redis.eval(RATE_LIMIT_SCRIPT, 1, `ratelimit:ai:ip:${ip}`, windowSeconds);

    if (typeof count !== "number") {
      throw new TypeError("Redis returned an invalid rate-limit count.");
    }

    return count <= maxRequests;
  } catch (error) {
    warnRedisFailure("rate limit check", error);
    return true;
  }
}
