import { getCachedJson, setCachedJson } from "./redis";

const API_BASE_URL = "https://world.openfoodfacts.org";
const CACHE_TTL_SECONDS = 24 * 60 * 60;
const SEARCH_PAGE_SIZE = 10;
const PRODUCT_FIELDS = [
  "code",
  "product_name",
  "product_name_en",
  "brands",
  "image_url",
  "image_front_url",
  "nutriscore_grade",
  "ingredients_text",
  "ingredients_text_en",
  "allergens_tags",
  "additives_tags",
].join(",");

export type OpenFoodFactsProduct = {
  barcode: string;
  productName: string;
  brand: string | null;
  imageUrl: string | null;
  nutriScore: string | null;
  ingredientsText: string;
  allergensTags: string[];
  additivesTags: string[];
  hasIngredients: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function readTags(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === "string" && Boolean(tag.trim()))
    : [];
}

function normalizeProduct(value: unknown, barcodeFallback?: string): OpenFoodFactsProduct | null {
  if (!isRecord(value)) return null;

  const barcode = readString(value.code, barcodeFallback);
  const productName = readString(value.product_name, value.product_name_en);
  if (!barcode || !productName) return null;

  const ingredientsText = readString(value.ingredients_text, value.ingredients_text_en) ?? "";
  const rawNutriScore = readString(value.nutriscore_grade)?.toUpperCase();

  return {
    barcode,
    productName,
    brand: readString(value.brands),
    imageUrl: readString(value.image_url, value.image_front_url),
    nutriScore: rawNutriScore && /^[A-E]$/.test(rawNutriScore) ? rawNutriScore : null,
    ingredientsText,
    allergensTags: readTags(value.allergens_tags),
    additivesTags: readTags(value.additives_tags),
    hasIngredients: ingredientsText.length > 0,
  };
}

function getUserAgent(): string {
  const userAgent = process.env.OPEN_FOOD_FACTS_USER_AGENT?.trim();
  if (!userAgent) {
    throw new Error("OPEN_FOOD_FACTS_USER_AGENT must be set before requesting Open Food Facts.");
  }
  return userAgent;
}

async function fetchJson(url: URL): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": getUserAgent(),
    },
  });

  if (!response.ok) {
    if (response.status === 404) return null;
    throw new OpenFoodFactsHttpError(response.status);
  }

  return response.json() as Promise<unknown>;
}

export class OpenFoodFactsHttpError extends Error {
  constructor(readonly status: number) {
    super(`Open Food Facts request failed with HTTP ${status}.`);
    this.name = "OpenFoodFactsHttpError";
  }
}

export async function getProductByBarcode(barcode: string): Promise<OpenFoodFactsProduct | null> {
  const normalizedBarcode = barcode.trim();
  if (!/^\d{8,14}$/.test(normalizedBarcode)) {
    throw new TypeError("barcode must contain 8 to 14 digits.");
  }

  const cacheKey = `off:barcode:${normalizedBarcode}`;
  const cached = await getCachedJson<OpenFoodFactsProduct>(cacheKey);
  if (cached !== null) return cached;

  const url = new URL(
    `${API_BASE_URL}/api/v2/product/${encodeURIComponent(normalizedBarcode)}.json`,
  );
  url.searchParams.set("fields", PRODUCT_FIELDS);
  const payload = await fetchJson(url);
  if (payload === null) return null;
  if (!isRecord(payload))
    throw new TypeError("Open Food Facts returned an invalid product response.");
  if (payload.status === 0) return null;
  if (payload.status !== 1) {
    throw new TypeError("Open Food Facts returned an unexpected product status.");
  }

  const product = normalizeProduct(payload.product, normalizedBarcode);
  if (!product) throw new TypeError("Open Food Facts product response is missing required fields.");

  await setCachedJson(cacheKey, product, CACHE_TTL_SECONDS);
  return product;
}

export async function searchProducts(query: string): Promise<OpenFoodFactsProduct[]> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) throw new TypeError("query must not be empty.");

  const cacheKey = `off:search:${normalizedQuery.toLowerCase()}`;
  const cached = await getCachedJson<OpenFoodFactsProduct[]>(cacheKey);
  if (cached !== null) return cached;

  const url = new URL(`${API_BASE_URL}/cgi/search.pl`);
  url.search = new URLSearchParams({
    search_terms: normalizedQuery,
    search_simple: "1",
    action: "process",
    json: "1",
    page_size: String(SEARCH_PAGE_SIZE),
    fields: PRODUCT_FIELDS,
  }).toString();

  const payload = await fetchJson(url);
  if (!isRecord(payload) || !Array.isArray(payload.products)) {
    throw new TypeError("Open Food Facts returned an invalid search response.");
  }

  const products = payload.products
    .map((product) => normalizeProduct(product))
    .filter((product): product is OpenFoodFactsProduct => product !== null);
  await setCachedJson(cacheKey, products, CACHE_TTL_SECONDS);
  return products;
}
