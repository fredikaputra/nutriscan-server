import { Router } from "express";
import { z } from "zod";
import { sendError, sendSuccess } from "../lib/http-response";
import { getProductByBarcode, searchProducts } from "../lib/openfoodfacts";

export const productsRouter = Router();

productsRouter.get("/barcode/:barcode", async (request, response, next) => {
  const barcode = z
    .string()
    .regex(/^\d{8,14}$/)
    .safeParse(request.params.barcode);
  if (!barcode.success) {
    sendError(response, 400, "INVALID_BARCODE", "Expected a barcode containing 8 to 14 digits.");
    return;
  }

  try {
    const product = await getProductByBarcode(barcode.data);
    if (!product) {
      sendError(
        response,
        404,
        "PRODUCT_NOT_FOUND",
        "No public product record was found for this barcode.",
      );
      return;
    }

    sendSuccess(response, product);
  } catch (error) {
    next(error);
  }
});

productsRouter.get("/search", async (request, response, next) => {
  const query = z.string().trim().min(1).safeParse(request.query.q);
  if (!query.success) {
    sendError(
      response,
      400,
      "SEARCH_QUERY_REQUIRED",
      "The search query is required and must not be empty.",
    );
    return;
  }

  try {
    sendSuccess(response, await searchProducts(query.data));
  } catch (error) {
    next(error);
  }
});
