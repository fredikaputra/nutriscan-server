import { Router } from "express";
import { sendSuccess } from "../lib/http-response";
import { prisma } from "../lib/prisma";
import { getCachedJson, setCachedJson } from "../lib/redis";

const CACHE_KEY = "community:trending";
const CACHE_TTL_SECONDS = 60;
const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const PRODUCT_SELECT = {
  id: true,
  barcode: true,
  productName: true,
  brand: true,
  imageUrl: true,
  nutriScore: true,
  latestHealthScore: true,
  totalScans: true,
  safeCount: true,
  cautionCount: true,
  avoidCount: true,
};

type FlagEvent = {
  flaggedAllergensJson: unknown;
  flaggedAdditivesJson: unknown;
};

type FlagCount = { name: string; count: number };

export type CommunityTrendingResponse = {
  mostScannedProducts: Array<{
    id: string;
    barcode: string;
    productName: string;
    brand: string | null;
    imageUrl: string | null;
    nutriScore: string | null;
    latestHealthScore: number;
    totalScans: number;
    safeCount: number;
    cautionCount: number;
    avoidCount: number;
  }>;
  highestHealthScorePicks: CommunityTrendingResponse["mostScannedProducts"];
  mostFlaggedProducts: CommunityTrendingResponse["mostScannedProducts"];
  topFlaggedAllergens: FlagCount[];
  topFlaggedAdditives: FlagCount[];
};

function countFlags(events: FlagEvent[], field: keyof FlagEvent): FlagCount[] {
  const counts = new Map<string, number>();

  for (const event of events) {
    const values = event[field];
    if (!Array.isArray(values)) continue;

    for (const value of values) {
      if (typeof value !== "string" || !value.trim()) continue;
      const name = value.trim();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }

  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))
    .slice(0, 5);
}

export const communityRouter = Router();

communityRouter.get("/trending", async (_request, response, next) => {
  try {
    const cached = await getCachedJson<CommunityTrendingResponse>(CACHE_KEY);
    if (cached !== null) {
      sendSuccess(response, cached);
      return;
    }

    const recentSince = new Date(Date.now() - RECENT_WINDOW_MS);
    const [mostScannedProducts, highestHealthScorePicks, mostFlaggedProducts, recentEvents] =
      await Promise.all([
        prisma.scannedProduct.findMany({
          select: PRODUCT_SELECT,
          orderBy: [{ totalScans: "desc" }, { id: "asc" }],
          take: 5,
        }),
        prisma.scannedProduct.findMany({
          select: PRODUCT_SELECT,
          orderBy: [{ latestHealthScore: "desc" }, { totalScans: "desc" }, { id: "asc" }],
          take: 5,
        }),
        prisma.scannedProduct.findMany({
          select: PRODUCT_SELECT,
          orderBy: [{ avoidCount: "desc" }, { id: "asc" }],
          take: 5,
        }),
        prisma.scanEvent.findMany({
          where: { createdAt: { gte: recentSince } },
          select: {
            flaggedAllergensJson: true,
            flaggedAdditivesJson: true,
          },
        }),
      ]);

    const result: CommunityTrendingResponse = {
      mostScannedProducts,
      highestHealthScorePicks,
      mostFlaggedProducts,
      topFlaggedAllergens: countFlags(recentEvents, "flaggedAllergensJson"),
      topFlaggedAdditives: countFlags(recentEvents, "flaggedAdditivesJson"),
    };

    await setCachedJson(CACHE_KEY, result, CACHE_TTL_SECONDS);
    sendSuccess(response, result);
  } catch (error) {
    next(error);
  }
});
