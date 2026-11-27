// Safe HTTP request logger that logs method, path, status, and latency without any body, tokens, or secrets.

export function requestLogger(req, res, next) {
  const start = Date.now();
  res.on("finish", () => {
    const durationMs = Date.now() - start;
    // Strip query strings so tokens or search params never leak into logs.
    const safePath = req.originalUrl.split("?")[0];
    console.log(`${req.method} ${safePath} ${res.statusCode} ${durationMs}ms`);
  });
  next();
}
