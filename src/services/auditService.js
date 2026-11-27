import { pool } from "../config/db.js";

// Inserts an entry into the audit_logs table for admin actions.
export async function logAdminAction({ adminId, action, targetType, targetId, details = null }) {
  await pool.query(
    `INSERT INTO audit_logs (admin_id, action, target_type, target_id, details)
     VALUES (?, ?, ?, ?, ?)`,
    [adminId, action, targetType, String(targetId), details],
  );
}
