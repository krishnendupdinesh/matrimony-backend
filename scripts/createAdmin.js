import bcrypt from "bcryptjs";
import { pool } from "../src/config/db.js";
import { ROLE_TEMPLATES } from "../src/config/permissions.js";

// Creates or upgrades a super admin account via CLI.
// Usage: npm run create-admin -- admin@example.com "StrongPassword123" 9876543210
const [email, password, mobile] = process.argv.slice(2);

if (!email || !password || !/^[6-9]\d{9}$/.test(mobile ?? "")) {
  console.error('Usage: npm run create-admin -- email "password" 10-digit-mobile');
  process.exit(1);
}

if (password.length < 12) {
  console.error("Use an admin password of at least 12 characters.");
  process.exit(1);
}

const cleanEmail = email.trim().toLowerCase();
const hash = await bcrypt.hash(password, 12);

const superPermsJson = JSON.stringify(ROLE_TEMPLATES.super_admin);
const [existing] = await pool.query("SELECT id FROM users WHERE email = ? LIMIT 1", [cleanEmail]);
if (existing.length > 0) {
  await pool.query(
    "UPDATE users SET role = 'admin', admin_role = 'super_admin', permissions = ?, status = 'approved', password_hash = ? WHERE id = ?",
    [superPermsJson, hash, existing[0].id],
  );
  console.log("Existing user upgraded to super_admin.");
} else {
  const profileCode = `SM${Math.floor(100000 + Math.random() * 900000)}`;
  await pool.query(
    `INSERT INTO users
      (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, role, admin_role, permissions, profile_code)
     VALUES ('Myself', 'Super Admin', 'male', '1990-01-01', 'Other', ?, ?, ?, 'approved', 'admin', 'super_admin', ?, ?)`,
    [mobile, cleanEmail, hash, superPermsJson, profileCode],
  );
  console.log("Super admin created.");
}

await pool.end();
