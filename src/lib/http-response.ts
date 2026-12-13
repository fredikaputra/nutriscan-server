import type { Response } from "express";

export type ApiError = {
  code: string;
  message: string;
  details?: unknown;
};

export type ApiSuccess<T> = {
  success: true;
  data: T;
};

export type ApiFailure = {
  success: false;
  error: ApiError;
};

export function formatApiError(code: string, message: string, details?: unknown): ApiError {
  return details === undefined ? { code, message } : { code, message, details };
}

export function sendSuccess<T>(response: Response, data: T, status = 200): Response<ApiSuccess<T>> {
  return response.status(status).json({ success: true, data });
}

export function sendError(
  response: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): Response<ApiFailure> {
  return response.status(status).json({
    success: false,
    error: formatApiError(code, message, details),
  });
}
