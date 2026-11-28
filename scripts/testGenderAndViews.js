// backend/scripts/testGenderAndViews.js — verifies opposite-gender rules and 24h profile_views notifications.
import assert from "node:assert/strict";
import http from "node:http";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import { io as ioClient } from "../../matrimony/node_modules/socket.io-client/build/esm/index.js";
import { pool } from "../src/config/db.js";
import { env } from "../src/config/env.js";
import { errorHandler, notFoundHandler } from "../src/middleware/errorHandler.js";
import discoveryRoutes from "../src/routes/discoveryRoutes.js";
import notificationRoutes from "../src/routes/notificationRoutes.js";
import profileRoutes from "../src/routes/profileRoutes.js";
import { closeSocketServer, setupSocketServer } from "../src/socket/index.js";
import { MEMBER_COOKIE } from "../src/utils/cookies.js";

const PORT = 5057;
const BASE = `http://127.0.0.1:${PORT}`;

function makeCookie(userId) {
  const token = jwt.sign({ sub: String(userId), role: "user" }, env.JWT_SECRET, { expiresIn: "1h" });
  return `${MEMBER_COOKIE}=${token}`;
}

async function api(path, cookie, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: options.method || "GET",
    headers: {
      Cookie: cookie,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

async function main() {
  // Ensure composite index exists on profile_views.
  const [idxRows] = await pool.query(
    "SHOW INDEX FROM profile_views WHERE Key_name = 'idx_views_pair_time'",
  );
  if (idxRows.length === 0) {
    await pool.query(
      "CREATE INDEX idx_views_pair_time ON profile_views (viewer_id, viewed_user_id, created_at)",
    );
    console.log("Created index idx_views_pair_time on profile_views.");
  }

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/profile", profileRoutes);
  app.use("/api/notifications", notificationRoutes);
  app.use("/api", discoveryRoutes);
  app.use(notFoundHandler);
  app.use(errorHandler);

  const server = http.createServer(app);
  setupSocketServer(server);
  await new Promise((resolve) => server.listen(PORT, "127.0.0.1", resolve));

  const tag = Date.now().toString().slice(-6);
  const createdIds = [];
  let sockB = null;

  try {
    // Create 4 test members: Female A (approved), Male B (approved), Female C (approved), Male D (pending).
    const members = [
      { code: `TFA${tag}`, name: "Ananya Nair", gender: "female", status: "approved", mobile: `9100${tag}`, email: `tfa${tag}@test.local` },
      { code: `TMB${tag}`, name: "Rahul Menon", gender: "male", status: "approved", mobile: `9200${tag}`, email: `tmb${tag}@test.local` },
      { code: `TFC${tag}`, name: "Meera Varma", gender: "female", status: "approved", mobile: `9300${tag}`, email: `tfc${tag}@test.local` },
      { code: `TMD${tag}`, name: "Arjun Das", gender: "male", status: "pending", mobile: `9400${tag}`, email: `tmd${tag}@test.local` },
    ];

    const ids = {};
    for (const m of members) {
      await pool.query(
        `INSERT INTO users (profile_code, profile_for, name, gender, dob, religion, mobile, email, password_hash, role, status)
         VALUES (?, 'Myself', ?, ?, '1997-05-15', 'Hindu', ?, ?, 'x', 'user', ?)`,
        [m.code, m.name, m.gender, m.mobile, m.email, m.status],
      );
      const [[row]] = await pool.query("SELECT id FROM users WHERE profile_code = ? LIMIT 1", [m.code]);
      ids[m.code] = String(row.id);
      createdIds.push(row.id);
      await pool.query("INSERT IGNORE INTO profiles (user_id, district, place) VALUES (?, 'Ernakulam', 'Kochi')", [row.id]);
    }

    const idA = ids[`TFA${tag}`];
    const idB = ids[`TMB${tag}`];
    const idC = ids[`TFC${tag}`];
    const idD = ids[`TMD${tag}`];
    const cookieA = makeCookie(idA);
    const cookieB = makeCookie(idB);

    // 1. Female A sees ONLY male approved profiles in /matches and /search; Male B sees ONLY female approved profiles.
    const matchesA = await api("/api/matches?limit=50", cookieA);
    assert.equal(matchesA.status, 200);
    assert.ok(matchesA.json.data.matches.every((m) => m.gender === "male" && m.id !== idA && m.id !== idD));
    assert.ok(matchesA.json.data.matches.some((m) => m.id === idB));

    const searchA = await api("/api/search?limit=50&gender=female", cookieA);
    assert.equal(searchA.status, 200);
    assert.ok(searchA.json.data.results.every((m) => m.gender === "male" && m.id !== idA && m.id !== idD));

    const searchB = await api("/api/search?limit=50&gender=male", cookieB);
    assert.equal(searchB.status, 200);
    assert.ok(searchB.json.data.results.every((m) => m.gender === "female" && m.id !== idB));
    console.log("PASS 1: Opposite-gender filtering enforced for female and male members (client gender param ignored)");

    // 2. Direct URL to same-gender profile (Female A -> Female C) and pending profile (Female A -> Male D) return 404.
    const sameGenderRes = await api(`/api/members/${idC}`, cookieA);
    assert.equal(sameGenderRes.status, 404);
    const pendingRes = await api(`/api/members/${idD}`, cookieA);
    assert.equal(pendingRes.status, 404);
    console.log("PASS 2: Direct URL to same-gender or inactive profile returns 404 without leaking existence");

    // 3. Attempting to change gender via PUT /api/profile is ignored.
    const editRes = await api("/api/profile", cookieA, { method: "PUT", body: { gender: "male", place: "Aluva" } });
    assert.equal(editRes.status, 200);
    const [[afterUser]] = await pool.query("SELECT gender FROM users WHERE id = ? LIMIT 1", [idA]);
    assert.equal(afterUser.gender, "female");
    console.log("PASS 3: Member-facing PUT /api/profile ignores gender edits");

    // 4. Connect Socket.IO as Member B; Member A opens B's profile -> B gets live notification; 2nd open within 24h sends no duplicate.
    const receivedNotifs = [];
    sockB = ioClient(BASE, {
      extraHeaders: { Cookie: cookieB },
      transports: ["websocket"],
    });
    await new Promise((resolve, reject) => {
      sockB.on("connect", resolve);
      sockB.on("connect_error", reject);
    });
    sockB.on("notification:new", (n) => receivedNotifs.push(n));

    const view1 = await api(`/api/members/${idB}`, cookieA);
    assert.equal(view1.status, 200);
    assert.equal(view1.json.data.member.id, idB);

    await new Promise((r) => setTimeout(r, 300));
    assert.equal(receivedNotifs.length, 1);
    assert.equal(receivedNotifs[0].kind, "profile_view");
    assert.equal(receivedNotifs[0].title, "Someone viewed your profile");
    assert.equal(receivedNotifs[0].body, "Ananya viewed your profile");
    assert.equal(receivedNotifs[0].link, `/profile/${idA}`);

    const view2 = await api(`/api/members/${idB}`, cookieA);
    assert.equal(view2.status, 200);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(receivedNotifs.length, 1);

    const [[viewCountRow]] = await pool.query(
      "SELECT COUNT(*) AS cnt FROM profile_views WHERE viewer_id = ? AND viewed_user_id = ?",
      [idA, idB],
    );
    assert.equal(Number(viewCountRow.cnt), 1);
    console.log("PASS 4: Live profile_view notification delivered once per 24h per viewer");

    // 5. Opening own profile returns 400 and records no view or notification.
    const selfRes = await api(`/api/members/${idA}`, cookieA);
    assert.equal(selfRes.status, 400);
    const [[selfViewRow]] = await pool.query(
      "SELECT COUNT(*) AS cnt FROM profile_views WHERE viewer_id = ? AND viewed_user_id = ?",
      [idA, idA],
    );
    assert.equal(Number(selfViewRow.cnt), 0);
    console.log("PASS 5: Viewing own profile creates no view record or notification");

    // 6. GET /api/profile-views returns viewer list cleanly.
    const pvRes = await api("/api/profile-views", cookieB);
    assert.equal(pvRes.status, 200);
    assert.equal(pvRes.json.data.count, 1);
    console.log("PASS 6: GET /api/profile-views returns latest viewers");

    console.log("ALL OPPOSITE-GENDER AND PROFILE-VIEW TESTS PASSED!");
  } finally {
    if (sockB) sockB.disconnect();
    if (createdIds.length > 0) {
      await pool.query("DELETE FROM notifications WHERE user_id IN (?)", [createdIds]);
      await pool.query("DELETE FROM profile_views WHERE viewer_id IN (?) OR viewed_user_id IN (?)", [createdIds, createdIds]);
      await pool.query("DELETE FROM profiles WHERE user_id IN (?)", [createdIds]);
      await pool.query("DELETE FROM users WHERE id IN (?)", [createdIds]);
    }
    await closeSocketServer();
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
