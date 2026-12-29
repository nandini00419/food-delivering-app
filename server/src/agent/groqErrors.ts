import Groq from "groq-sdk";
import { AppError } from "../utils/errors.js";

export function mapGroqError(error: unknown): AppError {
  if (error instanceof Groq.AuthenticationError) {
    return new AppError(
      502,
      "GROQ_AUTHENTICATION_FAILED",
      "Groq authentication failed. Verify GROQ_API_KEY in the project-root .env file and restart the API."
    );
  }
  if (error instanceof Groq.PermissionDeniedError) {
    return new AppError(
      502,
      "GROQ_ACCESS_DENIED",
      "Groq denied access to this model or account. Verify model access in your Groq console."
    );
  }
  if (error instanceof Groq.RateLimitError) {
    return new AppError(
      429,
      "GROQ_RATE_LIMITED",
      "Groq rate limit reached. Please retry shortly."
    );
  }
  if (error instanceof Groq.APIError && error.status === 404) {
    return new AppError(
      502,
      "GROQ_MODEL_NOT_FOUND",
      "Groq could not find the configured model. Verify GROQ_MODEL and confirm that the model is available for chat completions."
    );
  }
  if (
    error instanceof Groq.APIError &&
    typeof error.status === "number" &&
    error.status >= 500
  ) {
    return new AppError(
      503,
      "GROQ_SERVICE_ERROR",
      "Groq is temporarily unavailable. Please retry shortly."
    );
  }
  if (error instanceof Groq.APIError && error.status === 400) {
    return new AppError(
      502,
      "GROQ_INVALID_REQUEST",
      "Groq rejected the chat request. Verify the configured model and its tool-calling support."
    );
  }
  if (error instanceof Groq.APIConnectionError) {
    return new AppError(
      503,
      "GROQ_CONNECTION_FAILED",
      "Twiggy Genie could not connect to Groq. Check the API server's network connection and retry."
    );
  }
  return new AppError(
    503,
    "GROQ_UNAVAILABLE",
    "Groq chat is temporarily unavailable. Please retry shortly."
  );
}

export function getGroqErrorStatus(error: unknown): number | string {
  if (error instanceof Groq.APIError) return error.status ?? "connection";
  return error instanceof Error ? error.name : "unknown";
}
