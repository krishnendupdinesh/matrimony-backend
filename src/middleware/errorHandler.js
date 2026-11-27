import multer from "multer";
import { sendError } from "../utils/response.js";

// Handles unknown routes with a standard 404 JSON response.
export function notFoundHandler(_req, res) {
  return sendError(res, "Route not found.", 404);
}

// Central Express error handler that formats Multer, JSON, and application errors consistently.
export function errorHandler(err, _req, res, _next) {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return sendError(res, "Each uploaded image must be 5 MB or smaller.", 400);
    }
    if (err.code === "LIMIT_FILE_COUNT") {
      return sendError(res, "You can upload at most 5 photos at once.", 400);
    }
    return sendError(res, `Upload error: ${err.message}`, 400);
  }

  if (err?.type === "entity.parse.failed") {
    return sendError(res, "Invalid JSON in request body.", 400);
  }

  const statusCode = err?.statusCode || 500;
  if (statusCode === 503) {
    return sendError(res, err.message || "Service temporarily unavailable.", 503);
  }
  if (statusCode >= 500) {
    console.error("Unhandled server error:", err);
    return sendError(res, "Something went wrong on the server.", 500);
  }

  return sendError(res, err.message || "Request failed.", statusCode);
}
