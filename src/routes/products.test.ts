import express from "express";
import request from "supertest";

const mocks = vi.hoisted(() => ({
  getProductByBarcode: vi.fn(),
  searchProducts: vi.fn(),
}));

vi.mock("../lib/openfoodfacts", () => ({
  getProductByBarcode: mocks.getProductByBarcode,
  searchProducts: mocks.searchProducts,
}));

import { productsRouter } from "./products";

const app = express();
app.use("/api/products", productsRouter);

const product = {
  barcode: "1234567890123",
  productName: "Example Oats",
  brand: "Example Foods",
  imageUrl: null,
  nutriScore: "A",
  ingredientsText: "",
  allergensTags: [],
  additivesTags: [],
  hasIngredients: false,
};

describe("product lookup routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getProductByBarcode.mockResolvedValue(product);
    mocks.searchProducts.mockResolvedValue([product]);
  });

  it("returns a normalized product even when ingredients are missing", async () => {
    const response = await request(app).get("/api/products/barcode/1234567890123");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: product });
    expect(mocks.getProductByBarcode).toHaveBeenCalledWith("1234567890123");
  });

  it("returns a machine-readable error for an invalid barcode", async () => {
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

  it("returns a product-not-found error for an unknown barcode", async () => {
    mocks.getProductByBarcode.mockResolvedValue(null);

    const response = await request(app).get("/api/products/barcode/1234567890123");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "PRODUCT_NOT_FOUND",
        message: "No public product record was found for this barcode.",
      },
    });
  });

  it("requires a non-empty search query", async () => {
    const response = await request(app).get("/api/products/search");

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("SEARCH_QUERY_REQUIRED");
    expect(mocks.searchProducts).not.toHaveBeenCalled();
  });

  it("trims and searches the supplied query", async () => {
    const response = await request(app).get("/api/products/search?q=%20oats%20");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: [product] });
    expect(mocks.searchProducts).toHaveBeenCalledWith("oats");
  });
});
