import { ApiError, GoogleGenAI } from "@google/genai";
import { redis } from "../lib/redis";

const mocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
}));

vi.mock("@google/genai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@google/genai")>();
  return {
    ...actual,
    GoogleGenAI: vi.fn(function () {
      return { models: { generateContent: mocks.generateContent } };
    }),
  };
});

import { analyzeNutrition } from "../lib/gemini";
import { getProductByBarcode, searchProducts } from "../lib/openfoodfacts";

const analysisInput = {
  productName: "Example Oats",
  brand: "Example",
  ingredientsText: "Whole grain oats, sugar, salt",
  additivesTags: ["en:e330"],
  nutriScore: "A",
  allergens: ["Peanuts"],
  dietaryRules: ["Vegan"],
  avoidIngredients: ["Palm oil"],
};

describe("scanner integration libraries", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    mocks.generateContent.mockReset();
  });

  it("normalizes and caches Open Food Facts barcode results for 24 hours", async () => {
    vi.stubEnv("OPEN_FOOD_FACTS_USER_AGENT", "NutriScan test/1.0");
    vi.spyOn(redis, "get")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        JSON.stringify({
          barcode: "1234567890123",
          productName: "Example Oats",
          brand: "Example Foods",
          imageUrl: "https://images.example/oats.jpg",
          nutriScore: "A",
          ingredientsText: "Whole grain oats",
          allergensTags: ["en:peanuts"],
          additivesTags: ["en:e330"],
          hasIngredients: true,
        }),
      );
    const cacheWrite = vi.spyOn(redis, "set").mockResolvedValue("OK");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 1,
          product: {
            code: "1234567890123",
            product_name: "Example Oats",
            brands: "Example Foods",
            image_url: "https://images.example/oats.jpg",
            nutriscore_grade: "a",
            ingredients_text: "Whole grain oats",
            allergens_tags: ["en:peanuts"],
            additives_tags: ["en:e330"],
          },
        }),
        { status: 200 },
      ),
    );

    const product = await getProductByBarcode("1234567890123");
    const cachedProduct = await getProductByBarcode("1234567890123");

    expect(product).toEqual({
      barcode: "1234567890123",
      productName: "Example Oats",
      brand: "Example Foods",
      imageUrl: "https://images.example/oats.jpg",
      nutriScore: "A",
      ingredientsText: "Whole grain oats",
      allergensTags: ["en:peanuts"],
      additivesTags: ["en:e330"],
      hasIngredients: true,
    });
    expect(cachedProduct).toEqual(product);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({
      Accept: "application/json",
      "User-Agent": "NutriScan test/1.0",
    });
    expect(cacheWrite).toHaveBeenCalledWith(
      "off:barcode:1234567890123",
      JSON.stringify(product),
      "EX",
      86_400,
    );
  });

  it("normalizes and caches Open Food Facts search results", async () => {
    vi.stubEnv("OPEN_FOOD_FACTS_USER_AGENT", "NutriScan test/1.0");
    vi.spyOn(redis, "get").mockResolvedValue(null);
    vi.spyOn(redis, "set").mockResolvedValue("OK");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          products: [
            {
              code: "1234567890123",
              product_name: "Example Oats",
              ingredients_text: "",
            },
            { product_name: "Missing barcode" },
          ],
        }),
        { status: 200 },
      ),
    );

    const products = await searchProducts("  Example Oats  ");

    expect(products).toEqual([
      {
        barcode: "1234567890123",
        productName: "Example Oats",
        brand: null,
        imageUrl: null,
        nutriScore: null,
        ingredientsText: "",
        allergensTags: [],
        additivesTags: [],
        hasIngredients: false,
      },
    ]);
    expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("search_terms")).toBe(
      "Example Oats",
    );
    expect(redis.set).toHaveBeenCalledWith(
      "off:search:example oats",
      JSON.stringify(products),
      "EX",
      86_400,
    );
  });

  it("returns null for an Open Food Facts product that is not found", async () => {
    vi.stubEnv("OPEN_FOOD_FACTS_USER_AGENT", "NutriScan test/1.0");
    vi.spyOn(redis, "get").mockResolvedValue(null);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: 0, status_verbose: "product not found" }), {
        status: 200,
      }),
    );

    await expect(getProductByBarcode("1234567890123")).resolves.toBeNull();
  });

  it("requests a structured Gemini analysis and validates the verdict", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-api-key");
    const verdict = {
      safetyVerdict: "CAUTION",
      healthScore: 76,
      flaggedIngredients: ["Kacang tanah"],
      additives: ["Pengatur keasaman (E330)"],
      healthierSwaps: ["Pilih camilan oat dengan kandungan natrium lebih rendah."],
      summary: "Periksa keterangan alergen pada kemasan sebelum dikonsumsi.",
    };
    mocks.generateContent.mockResolvedValue({ text: JSON.stringify(verdict) });

    await expect(analyzeNutrition(analysisInput)).resolves.toEqual(verdict);

    expect(GoogleGenAI).toHaveBeenCalledWith({ apiKey: "test-api-key" });
    expect(mocks.generateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gemini-3.5-flash-lite",
        contents: expect.stringContaining("Bahasa Indonesia"),
        config: expect.objectContaining({
          responseMimeType: "application/json",
          responseSchema: expect.objectContaining({
            properties: expect.objectContaining({ safetyVerdict: expect.any(Object) }),
          }),
        }),
      }),
    );
    expect(mocks.generateContent.mock.calls[0][0].contents).toContain("Peanuts");
  });

  it("maps Gemini upstream 429 errors to a clear rate-limit error", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-api-key");
    mocks.generateContent.mockRejectedValue(new ApiError({ status: 429, message: "rate limit" }));

    await expect(analyzeNutrition(analysisInput)).rejects.toMatchObject({
      name: "GeminiRateLimitError",
      status: 429,
      message: "Gemini is rate-limiting requests. Please try again later.",
    });
  });
});
