import { randomInt } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { sendError, sendSuccess } from "../lib/http-response";
import { redis } from "../lib/redis";

const TRANSFER_TTL_SECONDS = 600;
const MAX_BUNDLE_BYTES = 256 * 1024;
const profileSchema = z.object({
  allergens: z.array(z.string().trim().min(1)),
  dietaryRules: z.array(z.string().trim().min(1)),
  avoidIngredients: z.array(z.string().trim().min(1)),
});
const historyItemSchema = z
  .object({
    id: z.string().min(1),
    barcode: z.string().nullable().optional(),
    productName: z.string().min(1),
    brand: z.string().nullable().optional(),
    imageUrl: z.string().url().nullable().optional(),
    sourceType: z.enum(["BARCODE", "SEARCH", "OCR", "MANUAL"]),
    safetyVerdict: z.enum(["SAFE", "CAUTION", "AVOID"]),
    healthScore: z.number().int().min(0).max(100),
    flaggedIngredients: z.array(z.string()),
    additives: z.array(z.string()),
    healthierSwaps: z.array(z.string()),
    summary: z.string(),
    scannedAt: z.string().min(1),
  })
  .loose();
const transferBundleSchema = z.object({
  profile: profileSchema,
  history: z.array(historyItemSchema).max(200),
});
const transferCodeSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
});

export const transferRouter = Router();

transferRouter.post("/export", async (request, response) => {
  const parsed = transferBundleSchema.safeParse(request.body);
  if (!parsed.success) {
    const details = parsed.error.issues.map(({ path, code, message }) => ({
      path: path.map(String),
      code,
      message,
    }));
    sendError(response, 400, "INVALID_TRANSFER_BUNDLE", "The transfer bundle is invalid.", details);
    return;
  }

  const serializedBundle = JSON.stringify(parsed.data);
  if (Buffer.byteLength(serializedBundle, "utf8") > MAX_BUNDLE_BYTES) {
    sendError(
      response,
      413,
      "TRANSFER_BUNDLE_TOO_LARGE",
      "The transfer bundle exceeds the 256 KB limit.",
    );
    return;
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = String(randomInt(100_000, 1_000_000));
    try {
      const stored = await redis.set(
        `transfer:${code}`,
        serializedBundle,
        "EX",
        TRANSFER_TTL_SECONDS,
        "NX",
      );
      if (stored === "OK") {
        sendSuccess(response, { code, expiresInSeconds: TRANSFER_TTL_SECONDS });
        return;
      }
    } catch (error) {
      console.error("Could not store device transfer bundle:", error);
      sendError(
        response,
        503,
        "TRANSFER_UNAVAILABLE",
        "Device transfer is temporarily unavailable.",
      );
      return;
    }
  }

  console.error("Could not allocate a unique device transfer code.");
  sendError(
    response,
    503,
    "TRANSFER_CODE_UNAVAILABLE",
    "A device transfer code could not be allocated.",
  );
});

transferRouter.post("/import", async (request, response) => {
  const parsedCode = transferCodeSchema.safeParse(request.body);
  if (!parsedCode.success) {
    const details = parsedCode.error.issues.map(({ path, code, message }) => ({
      path: path.map(String),
      code,
      message,
    }));
    sendError(
      response,
      400,
      "INVALID_TRANSFER_CODE",
      "The transfer code must contain exactly six digits.",
      details,
    );
    return;
  }

  let serializedBundle: string | null;
  try {
    serializedBundle = await redis.getdel(`transfer:${parsedCode.data.code}`);
  } catch (error) {
    console.error("Could not consume device transfer bundle:", error);
    sendError(response, 503, "TRANSFER_UNAVAILABLE", "Device transfer is temporarily unavailable.");
    return;
  }

  if (serializedBundle === null) {
    sendError(response, 404, "TRANSFER_CODE_NOT_FOUND", "The transfer code is invalid or expired.");
    return;
  }

  let bundle: unknown;
  try {
    bundle = JSON.parse(serializedBundle);
  } catch (error) {
    console.error("Stored device transfer bundle is invalid JSON:", error);
    sendError(
      response,
      500,
      "INVALID_STORED_TRANSFER_BUNDLE",
      "The stored transfer bundle is invalid.",
    );
    return;
  }

  const parsedBundle = transferBundleSchema.safeParse(bundle);
  if (!parsedBundle.success || Buffer.byteLength(serializedBundle, "utf8") > MAX_BUNDLE_BYTES) {
    console.error("Stored device transfer bundle failed validation.");
    sendError(
      response,
      500,
      "INVALID_STORED_TRANSFER_BUNDLE",
      "The stored transfer bundle is invalid.",
    );
    return;
  }

  sendSuccess(response, parsedBundle.data);
});
