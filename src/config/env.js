// Validates required environment variables on startup and exports typed config values.

const REQUIRED_VARS = [
  "DB_HOST",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME",
  "JWT_SECRET",
];

// Checks that all mandatory environment variables are present, exiting cleanly if any are missing.
export function validateEnv() {
  const missing = REQUIRED_VARS.filter((name) => !process.env[name] || !process.env[name].trim());
  if (!process.env.FRONTEND_URL?.trim() && !process.env.FRONTEND_ORIGIN?.trim()) {
    missing.push("FRONTEND_URL");
  }
  if (missing.length > 0) {
    console.error(`Missing required environment variables: ${missing.join(", ")}`);
    console.error("Set them in your host environment (e.g. Render dashboard) or in a local .env file.");
    process.exit(1);
  }
}

const isProduction = process.env.NODE_ENV === "production";

// Allow FRONTEND_URL (Vercel domain), optional FRONTEND_ORIGIN, plus http://localhost:3000.
const rawOrigins = [process.env.FRONTEND_URL || "", process.env.FRONTEND_ORIGIN || ""]
  .join(",")
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

const allowedOrigins = Array.from(new Set([...rawOrigins, "http://localhost:3000"]));

export const env = {
  NODE_ENV: process.env.NODE_ENV || "development",
  isProduction,
  PORT: Number(process.env.PORT || 5000),
  FRONTEND_URL: rawOrigins[0] || "http://localhost:3000",
  FRONTEND_ORIGIN: rawOrigins[0] || "http://localhost:3000",
  ALLOWED_ORIGINS: allowedOrigins,

  JWT_SECRET: process.env.JWT_SECRET || "",
  ADMIN_JWT_SECRET: process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET || "",

  COOKIE_SAMESITE: process.env.COOKIE_SAMESITE || (isProduction ? "none" : "lax"),
  COOKIE_SECURE: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === "true" : isProduction,
  COOKIE_DOMAIN: process.env.COOKIE_DOMAIN || undefined,

  DB_HOST: process.env.DB_HOST || "",
  DB_PORT: Number(process.env.DB_PORT || 4000),
  DB_USER: process.env.DB_USER || "",
  DB_PASSWORD: process.env.DB_PASSWORD || "",
  DB_NAME: process.env.DB_NAME || "",
  DB_SSL: process.env.DB_SSL === "true",

  CLOUDINARY_URL: process.env.CLOUDINARY_URL || "",
  CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME || "",
  CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY || "",
  CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET || "",

  SMTP_HOST: process.env.SMTP_HOST || "",
  SMTP_PORT: Number(process.env.SMTP_PORT || 587),
  SMTP_SECURE: process.env.SMTP_SECURE === "true",
  SMTP_USER: process.env.SMTP_USER || "",
  SMTP_PASS: process.env.SMTP_PASS || "",
  SMTP_FROM: process.env.SMTP_FROM || "Manasammatham <no-reply@manasammatham.in>",

  RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID || "",
  RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET || "",
  RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET || "",
};
