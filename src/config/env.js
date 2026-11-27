// Validates required environment variables on startup and exports typed config values.

const REQUIRED_VARS = [
  "DB_HOST",
  "DB_USER",
  "DB_PASSWORD",
  "DB_NAME",
  "JWT_SECRET",
  "FRONTEND_ORIGIN",
];

// Checks that all mandatory environment variables are present, exiting cleanly if any are missing.
export function validateEnv() {
  const missing = REQUIRED_VARS.filter((name) => !process.env[name] || !process.env[name].trim());
  if (missing.length > 0) {
    console.error(`Missing required environment variables: ${missing.join(", ")}`);
    console.error("Set them in your host environment (e.g. Render dashboard) or in a local .env file.");
    process.exit(1);
  }
}

const isProduction = process.env.NODE_ENV === "production";

// Parse FRONTEND_ORIGIN as a single origin or a comma-separated list, trimmed without trailing slashes.
const rawFrontendOrigin = process.env.FRONTEND_ORIGIN || "http://localhost:3000";
const allowedOrigins = rawFrontendOrigin
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

export const env = {
  NODE_ENV: process.env.NODE_ENV || "development",
  isProduction,
  PORT: Number(process.env.PORT || 5000),
  FRONTEND_ORIGIN: allowedOrigins[0] || "http://localhost:3000",
  ALLOWED_ORIGINS: allowedOrigins.length > 0 ? allowedOrigins : ["http://localhost:3000"],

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
  SMTP_FROM: process.env.SMTP_FROM || "Sammatham <no-reply@sammatham.in>",

  RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID || "",
  RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET || "",
  RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET || "",
};
