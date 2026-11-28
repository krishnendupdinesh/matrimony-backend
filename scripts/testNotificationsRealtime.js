import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { io } from "../../matrimony/node_modules/socket.io-client/build/esm/index.js";
import { pool } from "../src/config/db.js";
import { ROLE_TEMPLATES } from "../src/config/permissions.js";

const BASE_URL = process.env.TEST_BASE_URL || `http://127.0.0.1:${process.env.PORT || 5056}`;

// Sends an HTTP request with optional cookie and admin CSRF header.
async function api(path, { method = "GET", cookie = "", body, admin = false } = {}) {
  const headers = {};
  if (admin) headers["X-Requested-With"] = "sammatham-admin";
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

// Upserts a test user (member or admin) and returns its ID.
async function upsertUser({ name, email, mobile, password, role = "user", adminRole = null }) {
  const hash = await bcrypt.hash(password, 10);
  const perms = adminRole ? JSON.stringify(ROLE_TEMPLATES[adminRole]) : null;
  const [[existing]] = await pool.query("SELECT id FROM users WHERE email = ? LIMIT 1", [email]);
  if (existing) {
    await pool.query(
      "UPDATE users SET name = ?, password_hash = ?, role = ?, admin_role = ?, permissions = ?, status = 'approved' WHERE id = ?",
      [name, hash, role, adminRole, perms, existing.id],
    );
    return String(existing.id);
  }
  const code = `SMN${Math.floor(100000 + Math.random() * 900000)}`;
  await pool.query(
    `INSERT INTO users
      (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, role, admin_role, permissions, profile_code)
     VALUES ('Myself', ?, 'female', '1997-04-12', 'Hindu', ?, ?, ?, 'approved', ?, ?, ?, ?)`,
    [name, mobile, email, hash, role, adminRole, perms, code],
  );
  const [[created]] = await pool.query("SELECT id FROM users WHERE email = ? LIMIT 1", [email]);
  return String(created.id);
}

const PASS = "TestNotifPass123!";

async function runTests() {
  const memberAId = await upsertUser({
    name: "Notif Member A",
    email: "notif.member.a@sammatham.in",
    mobile: "9811100001",
    password: PASS,
  });
  const memberBId = await upsertUser({
    name: "Notif Member B",
    email: "notif.member.b@sammatham.in",
    mobile: "9811100002",
    password: PASS,
  });
  const adminId = await upsertUser({
    name: "Notif Test Admin",
    email: "notif.admin@sammatham.in",
    mobile: "9811100003",
    password: PASS,
    role: "admin",
    adminRole: "super_admin",
  });

  // Clean previous notifications/tickets for test users
  await pool.query("DELETE FROM notifications WHERE user_id IN (?, ?)", [memberAId, memberBId]);
  await pool.query("DELETE FROM support_tickets WHERE user_id IN (?, ?)", [memberAId, memberBId]);

  // Login Member A, Member B, and Admin
  const loginA = await api("/api/auth/login", {
    method: "POST",
    body: { identifier: "notif.member.a@sammatham.in", password: PASS },
  });
  assert.equal(loginA.status, 200);
  const cookieA = loginA.cookie;

  const loginB = await api("/api/auth/login", {
    method: "POST",
    body: { identifier: "notif.member.b@sammatham.in", password: PASS },
  });
  assert.equal(loginB.status, 200);
  const cookieB = loginB.cookie;

  const loginAdmin = await api("/api/admin/login", {
    method: "POST",
    admin: true,
    body: { email: "notif.admin@sammatham.in", password: PASS },
  });
  assert.equal(loginAdmin.status, 200);
  const cookieAdmin = loginAdmin.cookie;

  // 1. Confirm GET /api/notifications starts empty for Member A
  const initialA = await api("/api/notifications", { cookie: cookieA });
  assert.equal(initialA.status, 200);
  assert.equal(initialA.json.data.unreadCount, 0);
  assert.equal(initialA.json.data.notifications.length, 0);
  console.log("PASS 1: Logged-in member fetches real notifications from DB (initially empty)");

  // 2. Connect Member A & Member B sockets; trigger admin support reply for Member A
  const socketA = io(BASE_URL, {
    extraHeaders: { Cookie: cookieA },
    transports: ["websocket"],
  });
  const socketB = io(BASE_URL, {
    extraHeaders: { Cookie: cookieB },
    transports: ["websocket"],
  });

  await Promise.all([
    new Promise((resolve, reject) => {
      socketA.once("connect", resolve);
      socketA.once("connect_error", reject);
    }),
    new Promise((resolve, reject) => {
      socketB.once("connect", resolve);
      socketB.once("connect_error", reject);
    }),
  ]);

  let receivedByB = false;
  socketB.on("notification:new", () => {
    receivedByB = true;
  });

  const pushedToA = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for realtime notification")), 5000);
    socketA.once("notification:new", (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

  // Member A creates a support ticket, Admin replies -> triggers createNotification -> Socket.IO push
  const ticketRes = await api("/api/support", {
    method: "POST",
    cookie: cookieA,
    body: { category: "Account", subject: "Need help with profile", message: "Please check my account status." },
  });
  assert.equal(ticketRes.status, 201);
  const ticketId = ticketRes.json.data.ticket.id;

  const replyRes = await api(`/api/admin/support-tickets/${ticketId}`, {
    method: "PATCH",
    admin: true,
    cookie: cookieAdmin,
    body: { status: "resolved", adminReply: "Your issue has been resolved!" },
  });
  assert.equal(replyRes.status, 200);

  const realtimeNotif = await pushedToA;
  assert.equal(realtimeNotif.kind, "support");
  assert.match(realtimeNotif.title, /Need help with profile/);
  assert.equal(realtimeNotif.body, "Your issue has been resolved!");
  assert.equal(realtimeNotif.readAt, null);
  console.log("PASS 2: Realtime Socket.IO notification:new arrived instantly for Member A");

  // Create a second notification for Member A so we can test mark-one AND mark-all
  const replyRes2 = await api(`/api/admin/support-tickets/${ticketId}`, {
    method: "PATCH",
    admin: true,
    cookie: cookieAdmin,
    body: { status: "closed", adminReply: "Closing ticket now." },
  });
  assert.equal(replyRes2.status, 200);

  // 3. Mark one as read, then mark all as read, and verify DB persistence
  const listBeforeRead = await api("/api/notifications", { cookie: cookieA });
  assert.equal(listBeforeRead.json.data.unreadCount, 2);
  const firstId = listBeforeRead.json.data.notifications[0].id;

  const markOne = await api(`/api/notifications/${firstId}/read`, {
    method: "PATCH",
    cookie: cookieA,
  });
  assert.equal(markOne.status, 200);
  assert.equal(markOne.json.data.updated, true);

  const listAfterOne = await api("/api/notifications", { cookie: cookieA });
  assert.equal(listAfterOne.json.data.unreadCount, 1);

  // 4. Privacy check: Member B cannot see or mark Member A's notification
  const listB = await api("/api/notifications", { cookie: cookieB });
  assert.equal(listB.status, 200);
  assert.equal(listB.json.data.notifications.length, 0, "Member B must not see Member A's notifications");
  assert.equal(receivedByB, false, "Member B must not receive Member A's realtime socket pushes");

  const secondId = listAfterOne.json.data.notifications.find((n) => !n.readAt).id;
  const crossMark = await api(`/api/notifications/${secondId}/read`, {
    method: "PATCH",
    cookie: cookieB,
  });
  assert.equal(crossMark.status, 200);
  assert.equal(crossMark.json.data.updated, false, "Member B must not be able to mark Member A's notification");

  // Mark all as read as Member A and confirm persistence
  const markAll = await api("/api/notifications/read-all", {
    method: "PATCH",
    cookie: cookieA,
  });
  assert.equal(markAll.status, 200);
  assert.equal(markAll.json.data.updatedCount, 1);

  const listAfterAll = await api("/api/notifications", { cookie: cookieA });
  assert.equal(listAfterAll.json.data.unreadCount, 0);
  assert.ok(listAfterAll.json.data.notifications.every((n) => n.readAt !== null));
  console.log("PASS 3: Mark-one and mark-all persist cleanly across reloads");
  console.log("PASS 4: Privacy verified — Member B cannot see, receive, or update Member A's notifications");

  socketA.disconnect();
  socketB.disconnect();

  // Clean up test rows
  await pool.query("DELETE FROM notifications WHERE user_id IN (?, ?)", [memberAId, memberBId]);
  await pool.query("DELETE FROM support_tickets WHERE user_id IN (?, ?)", [memberAId, memberBId]);
  await pool.query("DELETE FROM audit_logs WHERE admin_id = ?", [adminId]);
  await pool.query("DELETE FROM users WHERE id IN (?, ?, ?)", [memberAId, memberBId, adminId]);

  console.log("\nALL LIVE & REALTIME NOTIFICATION TESTS PASSED!");
}

try {
  await runTests();
} finally {
  await pool.end();
}
