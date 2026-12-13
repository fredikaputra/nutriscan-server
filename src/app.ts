import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { sendError, sendSuccess } from "./lib/http-response";
import { communityRouter } from "./routes/community";
import { productsRouter } from "./routes/products";
import { scansRouter } from "./routes/scans";
import { transferRouter } from "./routes/transfer";

export const app = express();

app.set("trust proxy", 1);
app.use(cors({ origin: process.env.CLIENT_URL ?? false }));
app.use(express.json({ limit: "512kb" }));

app.get("/api/health", (_request, response) => {
  sendSuccess(response, { status: "ok" });
});

app.use("/api/community", communityRouter);
app.use("/api/products", productsRouter);
app.use("/api/scans", scansRouter);
app.use("/api/transfer", transferRouter);

function getClientErrorStatus(error: unknown): number | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status < 500
  ) {
    return error.status;
  }
  return undefined;
}

const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  const clientErrorStatus = getClientErrorStatus(error);
  if (clientErrorStatus !== undefined) {
    sendError(
      response,
      clientErrorStatus,
      clientErrorStatus === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_REQUEST",
      clientErrorStatus === 413
        ? "The request body exceeds the allowed size."
        : "The request is invalid.",
    );
    return;
  }

  console.error("Unhandled request error:", error);
  sendError(response, 500, "INTERNAL_SERVER_ERROR", "An unexpected server error occurred.");
};

app.use(errorHandler);
