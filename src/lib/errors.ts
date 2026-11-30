import { isAxiosError } from "axios";

export type ApiErrorDetail = {
  path?: string;
  code?: string;
  message: string;
};

export type ParsedApiError = {
  message: string;
  details?: ApiErrorDetail[];
};

function isExternalChatApiError(msg: unknown, status?: number): boolean {
  if (status === 502 || status === 504) return true;
  if (typeof msg !== "string") return false;
  const lower = msg.toLowerCase();
  return (
    lower.includes("external chat api error") ||
    lower.includes("request validation failed") ||
    lower.includes("unprocessable content") ||
    lower.includes("/api/v2/chat") ||
    lower.includes("/api/v1/chat") ||
    lower.includes("external chat api")
  );
}

export function parseApiError(error: unknown, fallback = "Something went wrong"): ParsedApiError {
  // Check if it's an axios error or a custom error with response structure
  if (isAxiosError(error) || (error && typeof error === "object" && "response" in error)) {
    const err = error as any;
    const statusCode = err.response?.status || err.response?.data?.code || err.status;
    const payload = (err.response?.data?.error ?? err.response?.data) as {
      message?: string;
      details?: ApiErrorDetail[];
    };

    let message = payload?.message ?? err.message ?? fallback;
    if (isExternalChatApiError(message, statusCode)) {
      message = "Please try again later";
    }

    return {
      message,
      details: Array.isArray(payload?.details) ? payload?.details : undefined,
    };
  }

  if (error instanceof Error) {
    let message = error.message || fallback;
    if (isExternalChatApiError(message)) {
      message = "Please try again later";
    }
    return { message };
  }

  return { message: fallback };
}

export function extractErrorMessage(error: unknown, fallback = "Something went wrong") {
  return parseApiError(error, fallback).message;
}
