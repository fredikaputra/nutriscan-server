import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { formatApiError, sendError, sendSuccess } from "../lib/http-response";
import { prisma } from "../lib/prisma";
import {
  analyzeNutrition,
  GeminiRateLimitError,
  nutritionAnalysisSchema,
  type NutritionAnalysis,
} from "../lib/gemini";
import { hashScanInput, normalizeProductKey } from "../lib/hash";
import { getProductByBarcode, type OpenFoodFactsProduct } from "../lib/openfoodfacts";
import {
  checkIpRateLimit,
  deleteCacheKey,
  getCachedJson,
  redis,
  setCachedJson,
} from "../lib/redis";

const SCAN_JOB_TTL_SECONDS = 300;
const VERDICT_CACHE_TTL_SECONDS = 24 * 60 * 60;
const profileSchema = z.object({
  allergens: z.array(z.string().trim().min(1)),
  dietaryRules: z.array(z.string().trim().min(1)),
  avoidIngredients: z.array(z.string().trim().min(1)),
});
const sourceTypeSchema = z.enum(["BARCODE", "SEARCH", "OCR", "MANUAL"]);
const productSchema = z.object({
  barcode: z
    .string()
    .regex(/^\d{8,14}$/)
    .optional(),
  productName: z.string().trim().min(1).max(250).optional(),
  brand: z.string().trim().max(250).nullable().optional(),
  imageUrl: z.string().url().nullable().optional(),
  nutriScore: z.enum(["A", "B", "C", "D", "E"]).nullable().optional(),
});
const prepareSchema = productSchema.extend({
  sourceType: sourceTypeSchema,
  ingredientsText: z.string().refine((value) => value.replace(/\s/g, "").length >= 5, {
    message: "ingredientsText must contain at least 5 non-whitespace characters.",
  }),
  profile: profileSchema,
});
const publicProductSchema = z.object({
  barcode: z.string(),
  productName: z.string(),
  brand: z.string().nullable(),
  imageUrl: z.string().nullable(),
  nutriScore: z.string().nullable(),
  ingredientsText: z.string(),
  allergensTags: z.array(z.string()),
  additivesTags: z.array(z.string()),
  hasIngredients: z.boolean(),
});
const scanJobSchema = prepareSchema.extend({
  scanJobId: z.string().uuid(),
  productName: z.string().trim().min(1).max(250),
  productKey: z.string(),
  verifiedProduct: publicProductSchema.nullable(),
});

type ScanJob = z.infer<typeof scanJobSchema>;

export const scansRouter = Router();

function sendEvent(
  response: import("express").Response,
  event: "step" | "complete" | "error",
  payload: unknown,
): void {
  response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function getVerifiedProductFields(product: OpenFoodFactsProduct) {
  return {
    barcode: product.barcode,
    productName: product.productName,
    brand: product.brand,
    imageUrl: product.imageUrl,
    nutriScore: product.nutriScore,
  };
}

async function recordCommunityScan(job: ScanJob, verdict: NutritionAnalysis): Promise<void> {
  const product = job.verifiedProduct;
  if (!product) return;

  await prisma.$transaction(async (transaction) => {
    const scannedProduct = await transaction.scannedProduct.upsert({
      where: { barcode: product.barcode },
      create: {
        ...getVerifiedProductFields(product),
        latestHealthScore: verdict.healthScore,
        totalScans: 1,
        safeCount: verdict.safetyVerdict === "SAFE" ? 1 : 0,
        cautionCount: verdict.safetyVerdict === "CAUTION" ? 1 : 0,
        avoidCount: verdict.safetyVerdict === "AVOID" ? 1 : 0,
      },
      update: {
        latestHealthScore: verdict.healthScore,
        lastScannedAt: new Date(),
        totalScans: { increment: 1 },
        safeCount: { increment: verdict.safetyVerdict === "SAFE" ? 1 : 0 },
        cautionCount: { increment: verdict.safetyVerdict === "CAUTION" ? 1 : 0 },
        avoidCount: { increment: verdict.safetyVerdict === "AVOID" ? 1 : 0 },
      },
    });

    await transaction.scanEvent.create({
      data: {
        productId: scannedProduct.id,
        sourceType: job.sourceType,
        safetyVerdict: verdict.safetyVerdict,
        healthScore: verdict.healthScore,
        flaggedAllergensJson: verdict.flaggedIngredients,
        flaggedAdditivesJson: verdict.additives,
      },
    });
  });

  await deleteCacheKey("community:trending");
}

scansRouter.post("/prepare", async (request, response, next) => {
  const parsed = prepareSchema.safeParse(request.body);
  if (!parsed.success) {
    const details = parsed.error.issues.map(({ path, code, message }) => ({
      path: path.map(String),
      code,
      message,
    }));
    sendError(response, 400, "INVALID_SCAN_REQUEST", "The scan request is invalid.", details);
    return;
  }

  const data = parsed.data;
  if (data.sourceType === "BARCODE" && !data.barcode) {
    sendError(response, 400, "BARCODE_REQUIRED", "A barcode is required for barcode scans.");
    return;
  }

  try {
    const verifiedProduct = data.barcode ? await getProductByBarcode(data.barcode) : null;
    if (data.sourceType === "BARCODE" && !verifiedProduct) {
      sendError(
        response,
        404,
        "PRODUCT_NOT_FOUND",
        "No public product record was found for this barcode.",
      );
      return;
    }

    const productName = verifiedProduct?.productName ?? data.productName;
    if (!productName) {
      sendError(response, 400, "PRODUCT_NAME_REQUIRED", "A product name is required.");
      return;
    }

    const scanJobId = randomUUID();
    const job = scanJobSchema.parse({
      ...data,
      scanJobId,
      productName,
      productKey: normalizeProductKey(verifiedProduct?.barcode, productName),
      verifiedProduct,
    });

    const stored = await setCachedJson(`scan:job:${scanJobId}`, job, SCAN_JOB_TTL_SECONDS);
    if (!stored) {
      sendError(response, 503, "SCAN_UNAVAILABLE", "The scan service is temporarily unavailable.");
      return;
    }

    sendSuccess(response, { scanJobId }, 202);
  } catch (error) {
    next(error);
  }
});

scansRouter.get("/stream/:scanJobId", async (request, response) => {
  const scanJobId = z.string().uuid().safeParse(request.params.scanJobId);
  if (!scanJobId.success) {
    sendError(response, 400, "INVALID_SCAN_JOB_ID", "The scan job ID is invalid.");
    return;
  }

  let rawJob: string | null;
  try {
    rawJob = await redis.getdel(`scan:job:${scanJobId.data}`);
  } catch (error) {
    console.error("Could not retrieve scan job from Redis:", error);
    sendError(response, 503, "SCAN_UNAVAILABLE", "The scan service is temporarily unavailable.");
    return;
  }

  if (rawJob === null) {
    sendError(response, 404, "SCAN_JOB_NOT_FOUND", "The scan job was not found or has expired.");
    return;
  }

  let job: ScanJob;
  try {
    job = scanJobSchema.parse(JSON.parse(rawJob));
  } catch (error) {
    console.error("Stored scan job is invalid:", error);
    sendError(response, 500, "INVALID_STORED_SCAN_JOB", "The stored scan job is invalid.");
    return;
  }

  response.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();

  const emitError = (code: string, message: string) => {
    sendEvent(response, "error", formatApiError(code, message));
    response.end();
  };

  try {
    sendEvent(response, "step", { step: "checking_cache" });
    const hash = hashScanInput(job.ingredientsText, job.profile);
    const cacheKey = `scan:verdict:${hash}`;
    const cachedValue = await getCachedJson<unknown>(cacheKey);
    const cachedVerdict = nutritionAnalysisSchema.safeParse(cachedValue);
    let verdict: NutritionAnalysis;

    if (cachedValue !== null && cachedVerdict.success) {
      verdict = cachedVerdict.data;
    } else {
      if (cachedValue !== null) {
        console.error("Discarding invalid cached nutrition verdict:", cacheKey);
        await deleteCacheKey(cacheKey);
      }

      const allowed = await checkIpRateLimit(request.ip || "unknown", 100, 600);
      if (!allowed) {
        emitError("RATE_LIMIT_EXCEEDED", "The scan rate limit was exceeded. Try again later.");
        return;
      }

      sendEvent(response, "step", { step: "parsing_ingredients" });
      sendEvent(response, "step", { step: "checking_allergens" });
      sendEvent(response, "step", { step: "scoring_nutrition" });
      verdict = await analyzeNutrition({
        productName: job.productName,
        brand: job.verifiedProduct?.brand ?? job.brand,
        ingredientsText: job.ingredientsText,
        additivesTags: job.verifiedProduct?.additivesTags ?? [],
        nutriScore: job.verifiedProduct?.nutriScore ?? job.nutriScore,
        ...job.profile,
      });

      const validatedVerdict = nutritionAnalysisSchema.safeParse(verdict);
      if (!validatedVerdict.success) {
        throw new TypeError("Nutrition analyzer returned an invalid verdict.");
      }
      verdict = validatedVerdict.data;
      await setCachedJson(cacheKey, verdict, VERDICT_CACHE_TTL_SECONDS);
    }

    await recordCommunityScan(job, verdict);
    sendEvent(response, "complete", { verdict });
    response.end();
  } catch (error) {
    console.error("Scan stream failed:", error);
    if (error instanceof GeminiRateLimitError) {
      emitError("GEMINI_RATE_LIMITED", "Gemini is rate limiting requests. Try again later.");
      return;
    }
    emitError("SCAN_FAILED", "The scan analysis failed.");
  }
});
