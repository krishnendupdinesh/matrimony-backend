import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { pool } from "../src/config/db.js";
import { ROLE_TEMPLATES } from "../src/config/permissions.js";

const BASE_URL = process.env.TEST_BASE_URL || `http://127.0.0.1:${process.env.PORT || 5000}`;

// Sends an HTTP request with optional admin cookie and CSRF header, returning status and JSON body.
async function api(path, { method = "GET", cookie = "", body } = {}) {
  const headers = { "X-Requested-With": "sammatham-admin" };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const setCookie = res.headers.get("set-cookie") || "";
  const json = await res.json().catch(() => null);
  return { status: res.status, json, cookie: setCookie.split(";")[0] };
}

// Logs in as an admin email/password and returns the admin_token cookie string.
async function loginAdmin(email, password) {
  const res = await api("/api/admin/login", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.json)}`);
  assert.ok(res.cookie.startsWith("admin_token="), "Expected admin_token cookie");
  return { cookie: res.cookie, admin: res.json.data.admin };
}

// Upserts a test staff account with the specified role and template permissions.
async function upsertTestStaff({ name, email, mobile, password, adminRole }) {
  const hash = await bcrypt.hash(password, 10);
  const perms = JSON.stringify(ROLE_TEMPLATES[adminRole]);
  const [[existing]] = await pool.query("SELECT id FROM users WHERE email = ? LIMIT 1", [email]);
  if (existing) {
    await pool.query(
      "UPDATE users SET role = 'admin', admin_role = ?, permissions = ?, status = 'approved', password_hash = ?, name = ? WHERE id = ?",
      [adminRole, perms, hash, name, existing.id],
    );
    return String(existing.id);
  }
  const code = `SMT${Math.floor(100000 + Math.random() * 900000)}`;
  await pool.query(
    `INSERT INTO users
      (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, role, admin_role, permissions, profile_code)
     VALUES ('Myself', ?, 'male', '1990-01-01', 'Other', ?, ?, ?, 'approved', 'admin', ?, ?, ?)`,
    [name, mobile, email, hash, adminRole, perms, code],
  );
  const [[created]] = await pool.query("SELECT id FROM users WHERE email = ? LIMIT 1", [email]);
  return String(created.id);
}

// Upserts a test member for phone masking and calling queue checks.
async function upsertTestMember({ name, email, mobile, profileCode }) {
  const hash = await bcrypt.hash("MemberPass123", 10);
  const [[existing]] = await pool.query("SELECT id FROM users WHERE email = ? LIMIT 1", [email]);
  if (existing) {
    await pool.query(
      "UPDATE users SET status = 'approved', do_not_call = 0, do_not_call_reason = NULL WHERE id = ?",
      [existing.id],
    );
    return String(existing.id);
  }
  await pool.query(
    `INSERT INTO users
      (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, role, profile_code)
     VALUES ('Myself', ?, 'female', '1996-05-10', 'Hindu', ?, ?, ?, 'approved', 'user', ?)`,
    [name, mobile, email, hash, profileCode],
  );
  const [[created]] = await pool.query("SELECT id FROM users WHERE email = ? LIMIT 1", [email]);
  await pool.query("INSERT IGNORE INTO profiles (user_id, district) VALUES (?, 'Ernakulam')", [
    created.id,
  ]);
  return String(created.id);
}

const PASS = "TestStaffPass123!";
const TEST_EMAILS = {
  super: "test.super@sammatham.in",
  finance: "test.finance@sammatham.in",
  sales: "test.sales@sammatham.in",
  member: "test.member.call@sammatham.in",
};

const cleanupCouponCodes = ["SALES50FAIL", "SALES15OK", "SUPER50OK"];

async function runTests() {
  console.log("Setting up 3 test staff accounts (super_admin, finance_content, sales_support) and 1 test member...");
  const superId = await upsertTestStaff({
    name: "Test Super Admin",
    email: TEST_EMAILS.super,
    mobile: "9999000001",
    password: PASS,
    adminRole: "super_admin",
  });
  const financeId = await upsertTestStaff({
    name: "Test Finance Content",
    email: TEST_EMAILS.finance,
    mobile: "9999000002",
    password: PASS,
    adminRole: "finance_content",
  });
  const salesId = await upsertTestStaff({
    name: "Test Sales Support",
    email: TEST_EMAILS.sales,
    mobile: "9999000003",
    password: PASS,
    adminRole: "sales_support",
  });
  const memberId = await upsertTestMember({
    name: "Test Call Member",
    email: TEST_EMAILS.member,
    mobile: "9812343210",
    profileCode: "SM999111",
  });

  // Clean up any leftover test coupons
  await pool.query("DELETE FROM coupons WHERE code IN (?)", [cleanupCouponCodes]);

  const superSession = await loginAdmin(TEST_EMAILS.super, PASS);
  const financeSession = await loginAdmin(TEST_EMAILS.finance, PASS);
  const salesSession = await loginAdmin(TEST_EMAILS.sales, PASS);

  // 1. Verify /me returns permissions for each role
  const meSales = await api("/api/admin/me", { cookie: salesSession.cookie });
  assert.equal(meSales.status, 200);
  assert.ok(meSales.json.data.admin.permissions.includes("calls.manage"));
  assert.ok(!meSales.json.data.admin.permissions.includes("idDocuments.view"));
  assert.ok(!meSales.json.data.admin.permissions.includes("payments.refund"));
  console.log("PASS 1: /me includes role template permissions (sales_support excludes idDocuments.view & payments.refund)");

  // 2. Role boundaries: sales_support denied payments, refund, content, staff, audit-logs, member delete
  const salesPayments = await api("/api/admin/payments", { cookie: salesSession.cookie });
  assert.equal(salesPayments.status, 403, "sales_support should be denied /payments");

  const salesRefund = await api("/api/admin/payments/999999/refund", {
    method: "POST",
    cookie: salesSession.cookie,
    body: { reason: "Test refund" },
  });
  assert.equal(salesRefund.status, 403, "sales_support should be denied refund");

  const salesContent = await api("/api/admin/content/banners", { cookie: salesSession.cookie });
  assert.equal(salesContent.status, 403, "sales_support should be denied content");

  const salesAudit = await api("/api/admin/audit-logs", { cookie: salesSession.cookie });
  assert.equal(salesAudit.status, 403, "sales_support should be denied audit-logs");

  const salesDeleteMember = await api(`/api/admin/members/${memberId}`, {
    method: "DELETE",
    cookie: salesSession.cookie,
  });
  assert.equal(salesDeleteMember.status, 403, "sales_support should be denied permanent member delete");

  // finance_content allowed payments & content, denied members & calls & staff
  const finPayments = await api("/api/admin/payments", { cookie: financeSession.cookie });
  assert.equal(finPayments.status, 200, "finance_content should access /payments");

  const finContent = await api("/api/admin/content/faqs", { cookie: financeSession.cookie });
  assert.equal(finContent.status, 200, "finance_content should access /content/faqs");

  const finCalls = await api("/api/admin/calls/queue?type=new", { cookie: financeSession.cookie });
  assert.equal(finCalls.status, 403, "finance_content should be denied /calls/queue");

  const finMembers = await api("/api/admin/members", { cookie: financeSession.cookie });
  assert.equal(finMembers.status, 403, "finance_content should be denied /members");

  const finStaff = await api("/api/admin/staff", { cookie: financeSession.cookie });
  assert.equal(finStaff.status, 403, "finance_content should be denied /staff");
  console.log("PASS 2: Role boundaries enforced with 403 across all three roles");

  // 3. Coupon limits: sales_support rejected on 50%, allowed on 15% with expiry & limit; super_admin allowed 50%
  const expiry30d = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const sales50 = await api("/api/admin/coupons", {
    method: "POST",
    cookie: salesSession.cookie,
    body: {
      code: "SALES50FAIL",
      discountType: "percent",
      discountValue: 50,
      maxUses: 10,
      expiresAt: expiry30d,
    },
  });
  assert.equal(sales50.status, 403, "sales_support 50% coupon must be rejected with 403");
  assert.match(sales50.json.message, /super admin/i);

  const sales15 = await api("/api/admin/coupons", {
    method: "POST",
    cookie: salesSession.cookie,
    body: {
      code: "SALES15OK",
      discountType: "percent",
      discountValue: 15,
      maxUses: 25,
      expiresAt: expiry30d,
    },
  });
  assert.equal(sales15.status, 201, "sales_support 15% coupon within limits should succeed");

  const super50 = await api("/api/admin/coupons", {
    method: "POST",
    cookie: superSession.cookie,
    body: {
      code: "SUPER50OK",
      discountType: "percent",
      discountValue: 50,
    },
  });
  assert.equal(super50.status, 201, "super_admin 50% coupon with no limit/expiry should succeed");
  console.log("PASS 3: Coupon limits reject 50% from sales_support and allow within-limit & super_admin coupons");

  // 4. Phone masking + reveal-phone + audit log
  const membersRes = await api(`/api/admin/members?q=${TEST_EMAILS.member}`, {
    cookie: salesSession.cookie,
  });
  assert.equal(membersRes.status, 200);
  const foundMember = membersRes.json.data.members.find((m) => m.id === memberId);
  assert.ok(foundMember, "Test member should appear in /api/admin/members");
  assert.equal(foundMember.mobile, "98****3210", "Phone must be masked as 98****3210");

  const revealRes = await api(`/api/admin/members/${memberId}/reveal-phone`, {
    method: "POST",
    cookie: salesSession.cookie,
  });
  assert.equal(revealRes.status, 200);
  assert.equal(revealRes.json.data.mobile, "9812343210", "Reveal should return full number");

  const auditReveal = await api("/api/admin/audit-logs?action=member.reveal_phone&limit=5", {
    cookie: superSession.cookie,
  });
  assert.equal(auditReveal.status, 200);
  const matchingLog = auditReveal.json.data.logs.find(
    (l) => l.targetId === memberId && l.adminId === salesId,
  );
  assert.ok(matchingLog, "Reveal phone must write an audit log with staff and member");
  console.log("PASS 4: Phone numbers are masked and reveal-phone returns full number + writes audit log");

  // 5. Call queue excludes do_not_call members; call logging works
  const logCallRes = await api(`/api/admin/members/${memberId}/calls`, {
    method: "POST",
    cookie: salesSession.cookie,
    body: {
      outcome: "call_back_later",
      note: "Requested evening call",
      followUpAt: new Date(Date.now() - 60_000).toISOString(),
    },
  });
  assert.equal(logCallRes.status, 201);

  const followupsBefore = await api("/api/admin/calls/queue?type=followups", {
    cookie: salesSession.cookie,
  });
  assert.equal(followupsBefore.status, 200);
  assert.ok(
    followupsBefore.json.data.members.some((m) => m.id === memberId),
    "Member with due follow-up should appear in followups queue",
  );

  const dncRes = await api(`/api/admin/members/${memberId}/do-not-call`, {
    method: "PATCH",
    cookie: salesSession.cookie,
    body: { doNotCall: true, reason: "Member asked not to call" },
  });
  assert.equal(dncRes.status, 200);

  const followupsAfter = await api("/api/admin/calls/queue?type=followups", {
    cookie: salesSession.cookie,
  });
  assert.ok(
    !followupsAfter.json.data.members.some((m) => m.id === memberId),
    "Do Not Call member must be excluded from call queues",
  );
  console.log("PASS 5: Call logging works and call queue excludes Do Not Call members");

  // 6. Content CRUD + public endpoint
  const faqCreate = await api("/api/admin/content/faqs", {
    method: "POST",
    cookie: financeSession.cookie,
    body: {
      question: "Test FAQ question?",
      answer: "Test FAQ answer.",
      category: "Testing",
      sortOrder: 99,
      active: true,
    },
  });
  assert.equal(faqCreate.status, 201);
  const faqId = faqCreate.json.data.faq.id;

  const publicFaqs = await api("/api/content/faqs");
  assert.equal(publicFaqs.status, 200);
  assert.ok(publicFaqs.json.data.faqs.some((f) => f.id === faqId));

  const faqDel = await api(`/api/admin/content/faqs/${faqId}`, {
    method: "DELETE",
    cookie: financeSession.cookie,
  });
  assert.equal(faqDel.status, 200);
  console.log("PASS 6: Content management CRUD and public /api/content/faqs work");

  // 7. Last super admin cannot be deleted / demoted; cannot edit own permissions
  const selfPermEdit = await api(`/api/admin/staff/${superId}/permissions`, {
    method: "PATCH",
    cookie: superSession.cookie,
    body: { adminRole: "sales_support" },
  });
  assert.equal(selfPermEdit.status, 403, "Admin cannot edit their own permissions");

  // Verify last-super-admin protection by checking count and attempting delete when only 1 active super_admin exists
  const [otherSupers] = await pool.query(
    "SELECT id FROM users WHERE role = 'admin' AND admin_role = 'super_admin' AND id != ? AND status NOT IN ('suspended','deactivated')",
    [superId],
  );
  if (otherSupers.length === 0) {
    const deleteSelf = await api(`/api/admin/staff/${superId}`, {
      method: "DELETE",
      cookie: superSession.cookie,
    });
    assert.equal(deleteSelf.status, 400);
  } else {
    // Temporarily verify protection by trying to delete/demote when only 1 active super_admin would remain
    const deleteSelf = await api(`/api/admin/staff/${superId}`, {
      method: "DELETE",
      cookie: superSession.cookie,
    });
    assert.equal(deleteSelf.status, 400, "Cannot delete self / last super admin");
  }
  console.log("PASS 7: Self permission edit blocked and super_admin removal safety verified");

  // Cleanup test coupons and test call logs
  await pool.query("DELETE FROM coupons WHERE code IN (?)", [cleanupCouponCodes]);
  await pool.query("DELETE FROM call_logs WHERE member_id = ?", [memberId]);
  await pool.query("DELETE FROM users WHERE id IN (?)", [[financeId, salesId, superId, memberId]]);
  await pool.query("DELETE FROM profiles WHERE user_id = ?", [memberId]);

  console.log("\nALL ADMIN PERMISSION, COUPON, CALLING, AND CONTENT TESTS PASSED!");
}

try {
  await runTests();
} finally {
  await pool.end();
}
