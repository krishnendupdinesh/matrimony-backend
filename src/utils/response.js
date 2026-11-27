// Standard response helpers so every API endpoint returns a consistent JSON shape.

// Sends a successful JSON response: { success: true, data }.
export function sendSuccess(res, data = {}, statusCode = 200) {
  return res.status(statusCode).json({ success: true, data });
}

// Sends an error JSON response: { success: false, message }.
export function sendError(res, message, statusCode = 400) {
  return res.status(statusCode).json({ success: false, message });
}

// Formats the first Zod validation error into a clean human-readable message.
export function formatZodError(zodError) {
  const first = zodError.issues?.[0];
  if (!first) return "Invalid request data.";
  const field = first.path?.length ? `${first.path.join(".")}: ` : "";
  return `${field}${first.message}`;
}
