import { readFileSync } from "node:fs";
import { pool } from "./config/db.js";
import { ROLE_TEMPLATES } from "./config/permissions.js";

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
await runSchemaFile("./schema5.sql");
await runSchemaFile("./schema6.sql");

// Incremental column additions and status enum updates for existing databases.
const alters = [
  "ALTER TABLE users ADD COLUMN role ENUM('user','admin') NOT NULL DEFAULT 'user'",
  "ALTER TABLE users ADD COLUMN admin_role VARCHAR(30) NULL DEFAULT NULL",
  "ALTER TABLE users MODIFY COLUMN admin_role VARCHAR(30) NULL DEFAULT NULL",
  "ALTER TABLE users ADD COLUMN permissions JSON NULL",
  "ALTER TABLE users ADD COLUMN do_not_call BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE users ADD COLUMN do_not_call_reason VARCHAR(300) NULL",
  "ALTER TABLE users ADD COLUMN do_not_call_by BIGINT NULL",
  "ALTER TABLE users ADD COLUMN do_not_call_at TIMESTAMP NULL",
  "ALTER TABLE users ADD COLUMN profile_code VARCHAR(20) NULL",
  "ALTER TABLE users ADD COLUMN rejection_reason VARCHAR(300) NULL",
  "ALTER TABLE users ADD COLUMN suspension_reason VARCHAR(300) NULL",
  "ALTER TABLE users ADD COLUMN deactivated_at TIMESTAMP NULL",
  "ALTER TABLE users MODIFY COLUMN status ENUM('pending','pending_otp','pending_review','approved','rejected','suspended','deactivated') NOT NULL DEFAULT 'pending'",
  "ALTER TABLE users MODIFY COLUMN gender ENUM('male','female') NULL",
  "ALTER TABLE users MODIFY COLUMN dob DATE NULL",
  "ALTER TABLE photos ADD COLUMN public_id VARCHAR(255) NULL",
  "ALTER TABLE photos ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
  "ALTER TABLE orders ADD COLUMN razorpay_order_id VARCHAR(120) NULL",
  "ALTER TABLE orders ADD COLUMN subtotal_inr INT NOT NULL DEFAULT 0",
  "ALTER TABLE orders ADD COLUMN discount_inr INT NOT NULL DEFAULT 0",
  "ALTER TABLE orders ADD COLUMN gst_inr INT NOT NULL DEFAULT 0",
  "ALTER TABLE orders ADD COLUMN webhook_event_id VARCHAR(120) NULL",
  "ALTER TABLE support_tickets ADD COLUMN admin_reply TEXT NULL",
  "ALTER TABLE support_tickets ADD COLUMN handled_by BIGINT NULL",
  "ALTER TABLE profiles ADD COLUMN body_type VARCHAR(30) NOT NULL DEFAULT ''",
  "ALTER TABLE reviews ADD COLUMN photo_fit ENUM('cover','contain') NOT NULL DEFAULT 'cover'",
  "ALTER TABLE reviews ADD COLUMN photo_position VARCHAR(30) NOT NULL DEFAULT '50% 30%'",
  "ALTER TABLE reviews ADD COLUMN photo_zoom DECIMAL(3,2) NOT NULL DEFAULT 1.00",
  "ALTER TABLE reviews ADD COLUMN photo_height INT NOT NULL DEFAULT 240",
  // Live chat: last message metadata, delivery/seen status, and user presence last_seen.
  "ALTER TABLE users ADD COLUMN last_seen TIMESTAMP NULL",
  "ALTER TABLE conversations ADD COLUMN last_message_id BIGINT NULL",
  "ALTER TABLE conversations ADD COLUMN last_message_at TIMESTAMP NULL",
  "ALTER TABLE messages ADD COLUMN receiver_id BIGINT NULL",
  "ALTER TABLE messages ADD COLUMN status ENUM('sent','delivered','seen') NOT NULL DEFAULT 'sent'",
  "ALTER TABLE messages ADD COLUMN delivered_at TIMESTAMP NULL",
  "ALTER TABLE messages ADD COLUMN seen_at TIMESTAMP NULL",
  // Ad banner placement (hero carousel vs bottom horizontal ad cards).
  "ALTER TABLE banners ADD COLUMN placement ENUM('hero','bottom') NOT NULL DEFAULT 'hero'",
  // Admin-assisted profile editing & horoscope document support.
  "ALTER TABLE profiles ADD COLUMN edited_by_staff_at TIMESTAMP NULL",
  "ALTER TABLE profiles ADD COLUMN edited_by_staff_id BIGINT NULL",
  "ALTER TABLE profiles ADD COLUMN horoscope_url VARCHAR(500) NULL",
  "ALTER TABLE profiles ADD COLUMN horoscope_public_id VARCHAR(255) NULL",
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
  "CREATE INDEX idx_msg_receiver_status ON messages (receiver_id, status)",
  "CREATE INDEX idx_conv_last_msg ON conversations (last_message_at)",
  "CREATE INDEX idx_audit_admin ON audit_logs (admin_id, created_at)",
];

for (const statement of indexes) {
  await runSafeAlter(statement);
}

// Backfill receiver_id and seen status for any pre-existing messages.
await pool.query(
  `UPDATE messages m
     JOIN conversations c ON c.id = m.conversation_id
      SET m.receiver_id = IF(m.sender_id = c.user_a, c.user_b, c.user_a)
    WHERE m.receiver_id IS NULL`,
);
await pool.query(
  `UPDATE messages
      SET status = 'seen', seen_at = COALESCE(seen_at, read_at)
    WHERE read_at IS NOT NULL AND status != 'seen'`,
);
await pool.query(
  `UPDATE conversations c
      SET c.last_message_id = (
            SELECT m.id FROM messages m
             WHERE m.conversation_id = c.id
             ORDER BY m.created_at DESC, m.id DESC LIMIT 1
          ),
          c.last_message_at = (
            SELECT m.created_at FROM messages m
             WHERE m.conversation_id = c.id
             ORDER BY m.created_at DESC, m.id DESC LIMIT 1
          )
    WHERE c.last_message_id IS NULL`,
);

// Backfill admin_role and migrate legacy roles (moderator, support -> sales_support).
await pool.query(
  "UPDATE users SET admin_role = 'super_admin' WHERE role = 'admin' AND admin_role IS NULL",
);
await pool.query(
  "UPDATE users SET admin_role = 'sales_support' WHERE role = 'admin' AND admin_role IN ('moderator', 'support')",
);

// Backfill permissions JSON array for existing admin staff from their role template.
const [adminsWithoutPerms] = await pool.query(
  "SELECT id, admin_role FROM users WHERE role = 'admin' AND permissions IS NULL",
);
for (const staff of adminsWithoutPerms) {
  const roleKey = staff.admin_role || "super_admin";
  const template = ROLE_TEMPLATES[roleKey] || ROLE_TEMPLATES.sales_support;
  await pool.query("UPDATE users SET permissions = ? WHERE id = ?", [
    JSON.stringify(template),
    staff.id,
  ]);
}

// Seed 3 initial approved reviews if the reviews table is completely empty so admins can manage them.
const [[reviewCount]] = await pool.query("SELECT COUNT(*) AS cnt FROM reviews");
if (Number(reviewCount?.cnt || 0) === 0) {
  await pool.query(
    `INSERT INTO reviews (name, place, rating, comment, photo_url, photo_fit, photo_position, photo_zoom, photo_height, status)
     VALUES
       ('Meera & Vishnu', 'Married in Thrissur', 5, 'Our parents compared horoscopes first, then we found out we love the same old Malayalam films. By the third call, both families were laughing.', '/images/stories/meera-vishnu.jpg', 'cover', '50% 30%', 1.00, 240, 'approved'),
       ('Sreejith & Ananya', 'Working in Dubai · Kochi', 5, 'I only had two free evenings a week to look. The verified profiles and horoscope filters saved our families hours.', '/images/stories/sreejith.jpg', 'cover', '50% 30%', 1.00, 240, 'approved'),
       ('Nimmy & Arjun', 'Kottayam', 5, 'The advisor spoke to my parents in Malayalam and never rushed them. Everything felt genuine and respectful from day one.', '/images/stories/nimmy.jpg', 'cover', '50% 30%', 1.00, 240, 'approved')`,
  );
}

// Seed default subscription plans if subscription_plans is empty.
const [[planCount]] = await pool.query("SELECT COUNT(*) AS cnt FROM subscription_plans");
if (Number(planCount?.cnt || 0) === 0) {
  await pool.query(
    `INSERT INTO subscription_plans
      (id, name, blurb, price_inr, months, period_label, contacts_limit, cta_label, popular, active, sort_order, features_json)
     VALUES
       ('free', 'Free', 'Create a profile and start browsing.', 0, 0, 'Always free', 0, 'Current plan', 0, 1, 0, ?),
       ('gold', 'Gold', 'Everything you need to get started.', 2999, 3, '3 months', 40, 'Choose Gold', 0, 1, 1, ?),
       ('diamond', 'Diamond', 'Our most chosen plan.', 4999, 6, '6 months', 100, 'Choose Diamond', 1, 1, 2, ?),
       ('platinum', 'Platinum', 'Best value for a longer search.', 7999, 12, '12 months', 250, 'Choose Platinum', 0, 1, 3, ?)`,
    [
      JSON.stringify(["Create and edit your profile", "Browse matches", "Send limited interests", "Receive interests"]),
      JSON.stringify(["View 40 contact numbers", "Send unlimited interests", "Chat with accepted matches", "See who viewed your profile"]),
      JSON.stringify(["View 100 contact numbers", "Unlimited interests and chat", "Horoscope matching (porutham)", "Profile highlighted in search", "Priority support"]),
      JSON.stringify(["View 250 contact numbers", "Everything in Diamond", "Dedicated relationship manager", "Verified badge fast-track", "Profile boost every month"]),
    ],
  );
}

const [tables] = await pool.query("SHOW TABLES");
console.log(`TiDB migration complete. ${tables.length} tables ready.`);
await pool.end();
