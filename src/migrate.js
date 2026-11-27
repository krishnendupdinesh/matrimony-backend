import { readFileSync } from "node:fs";
import { pool } from "./config/db.js";

// Executes all semicolon-separated SQL statements in a schema file.
async function runSchemaFile(relativePath) {
  const rawSql = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  const cleanedSql = rawSql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");

  const statements = cleanedSql
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const statement of statements) {
    await pool.query(statement);
  }
}

// Runs a schema alteration safely, ignoring errors when a column or index already exists.
async function runSafeAlter(statement) {
  try {
    await pool.query(statement);
  } catch (error) {
    const ignorable = new Set(["ER_DUP_FIELDNAME", "ER_DUP_KEYNAME", "ER_CANT_DROP_FIELD_OR_KEY"]);
    if (!ignorable.has(error.code)) {
      throw error;
    }
  }
}

await runSchemaFile("./schema.sql");
await runSchemaFile("./schema2.sql");
await runSchemaFile("./schema3.sql");
await runSchemaFile("./schema4.sql");

// Incremental column additions and status enum updates for existing databases.
const alters = [
  "ALTER TABLE users ADD COLUMN role ENUM('user','admin') NOT NULL DEFAULT 'user'",
  "ALTER TABLE users ADD COLUMN admin_role ENUM('super_admin','moderator','support') NULL DEFAULT NULL",
  "ALTER TABLE users ADD COLUMN profile_code VARCHAR(20) NULL",
  "ALTER TABLE users ADD COLUMN rejection_reason VARCHAR(300) NULL",
  "ALTER TABLE users ADD COLUMN suspension_reason VARCHAR(300) NULL",
  "ALTER TABLE users ADD COLUMN deactivated_at TIMESTAMP NULL",
  "ALTER TABLE users MODIFY COLUMN status ENUM('pending','pending_otp','pending_review','approved','rejected','suspended','deactivated') NOT NULL DEFAULT 'pending'",
  "ALTER TABLE photos ADD COLUMN public_id VARCHAR(255) NULL",
  "ALTER TABLE photos ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
  "ALTER TABLE orders ADD COLUMN razorpay_order_id VARCHAR(120) NULL",
  "ALTER TABLE orders ADD COLUMN subtotal_inr INT NOT NULL DEFAULT 0",
  "ALTER TABLE orders ADD COLUMN discount_inr INT NOT NULL DEFAULT 0",
  "ALTER TABLE orders ADD COLUMN gst_inr INT NOT NULL DEFAULT 0",
  "ALTER TABLE orders ADD COLUMN webhook_event_id VARCHAR(120) NULL",
  "ALTER TABLE support_tickets ADD COLUMN admin_reply TEXT NULL",
  "ALTER TABLE support_tickets ADD COLUMN handled_by BIGINT NULL",
];

for (const statement of alters) {
  await runSafeAlter(statement);
}

// Search, messaging, notification, order, and audit indexes for production query performance.
const indexes = [
  "CREATE UNIQUE INDEX uq_users_profile_code ON users (profile_code)",
  "CREATE INDEX idx_users_search ON users (gender, status, religion, dob)",
  "CREATE INDEX idx_users_created ON users (created_at)",
  "CREATE INDEX idx_profiles_district ON profiles (district)",
  "CREATE INDEX idx_profiles_community ON profiles (community)",
  "CREATE INDEX idx_profiles_marital ON profiles (marital_status)",
  "CREATE INDEX idx_orders_razorpay ON orders (razorpay_order_id)",
  "CREATE INDEX idx_orders_user_status ON orders (user_id, status, created_at)",
  "CREATE INDEX idx_notif_user_read ON notifications (user_id, read_at, created_at)",
  "CREATE INDEX idx_msg_conv_read ON messages (conversation_id, read_at)",
  "CREATE INDEX idx_audit_admin ON audit_logs (admin_id, created_at)",
];

for (const statement of indexes) {
  await runSafeAlter(statement);
}

// Backfill admin_role for any existing admin rows that don't have one set yet.
await pool.query(
  "UPDATE users SET admin_role = 'super_admin' WHERE role = 'admin' AND admin_role IS NULL",
);

const [tables] = await pool.query("SHOW TABLES");
console.log(`TiDB migration complete. ${tables.length} tables ready.`);
await pool.end();
