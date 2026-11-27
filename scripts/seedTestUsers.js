import bcrypt from "bcryptjs";
import { pool } from "../src/config/db.js";

const hash = await bcrypt.hash("Sammatham123", 12);

// 1. Approved female member
await pool.query(
  `INSERT INTO users
     (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, profile_code)
   VALUES
     ('Myself', 'Anjana Nair', 'female', '1998-05-14', 'Hindu', '9876543210', 'anjana@sammatham.in', ?, 'approved', 'SM100001')
   ON DUPLICATE KEY UPDATE
     password_hash = VALUES(password_hash),
     status = 'approved'`,
  [hash],
);

// 2. Pending male member (for testing admin approvals)
await pool.query(
  `INSERT INTO users
     (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, profile_code)
   VALUES
     ('Myself', 'Arjun Menon', 'male', '1996-08-20', 'Hindu', '9876543211', 'arjun@sammatham.in', ?, 'pending', 'SM100002')
   ON DUPLICATE KEY UPDATE
     password_hash = VALUES(password_hash),
     status = 'pending'`,
  [hash],
);

console.log("Seeded 2 test accounts in TiDB.");
await pool.end();
