import mysql from "mysql2/promise";
import { env } from "./env.js";

// Shared TiDB Cloud connection pool for the entire backend.
export const pool = mysql.createPool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
  supportBigNumbers: true,
  bigNumberStrings: true,
  waitForConnections: true,
  connectionLimit: 10,
  connectTimeout: 15_000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10_000,
  ssl: env.DB_SSL ? { minVersion: "TLSv1.2", rejectUnauthorized: true } : undefined,
});

// Runs a lightweight query to verify that the database connection is alive.
export async function pingDb() {
  const [[row]] = await pool.query("SELECT 1 AS ok, VERSION() AS version");
  return row;
}
