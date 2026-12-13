import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { communityRouter } from "./routes/community";

export const app = express();

app.set("trust proxy", 1);
app.use(cors({ origin: process.env.CLIENT_URL ?? false }));
app.use(express.json({ limit: "512kb" }));

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok" });
});

app.use("/api/community", communityRouter);

const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  console.error("Unhandled request error:", error);
  response.status(500).json({ error: "Internal server error" });
};

app.use(errorHandler);
