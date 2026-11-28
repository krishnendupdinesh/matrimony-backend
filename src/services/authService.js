import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { pool } from "../config/db.js";
import {
  deleteCloudinaryImage,
  isCloudinaryConfigured,
  uploadMemberPhoto,
} from "../config/cloudinary.js";
import { env } from "../config/env.js";
import { processImageBuffer } from "../utils/image.js";
import { sendPasswordResetEmail } from "../utils/email.js";

const MIN_AGE = { male: 21, female: 18 };
const DUMMY_PASSWORD_HASH = "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali";

// Calculates age in whole years from a YYYY-MM-DD date string.
export function calculateAge(dobString) {
  const birth = new Date(dobString);
  if (Number.isNaN(birth.getTime())) return -1;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const beforeBirthday =
    now.getMonth() < birth.getMonth() ||
    (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate());
  if (beforeBirthday) age -= 1;
  return age;
}

// Generates a unique-looking Sammatham profile code such as SM482910.
function generateProfileCode() {
  return `SM${crypto.randomInt(100000, 999999)}`;
}

// Creates a new member, their profile, default settings, and 1-5 Cloudinary photos atomically.
export async function registerMember(fields, files) {
  const age = calculateAge(fields.dob);
  const minAge = MIN_AGE[fields.gender];
  if (age < minAge || age > 80) {
    const err = new Error(`Minimum age to register for ${fields.gender} is ${minAge} years.`);
    err.statusCode = 400;
    throw err;
  }

  if (!files || files.length < 1 || files.length > 5) {
    const err = new Error("Please upload between 1 and 5 profile photos.");
    err.statusCode = 400;
    throw err;
  }

  if (!isCloudinaryConfigured()) {
    const err = new Error("Photo storage (Cloudinary) is not configured yet.");
    err.statusCode = 503;
    throw err;
  }

  // Check uniqueness before doing image processing and uploads.
  const [existing] = await pool.query(
    "SELECT id, mobile, email FROM users WHERE mobile = ? OR email = ? LIMIT 1",
    [fields.mobile, fields.email],
  );
  if (existing.length > 0) {
    const fieldName = existing[0].mobile === fields.mobile ? "mobile number" : "email address";
    const err = new Error(`This ${fieldName} is already registered.`);
    err.statusCode = 409;
    throw err;
  }

  // Decode, validate, and compress every photo with sharp before uploading.
  const cleanedBuffers = [];
  for (const file of files) {
    const cleaned = await processImageBuffer(file.buffer);
    if (!cleaned) {
      const err = new Error("One of the uploaded files is not a valid image.");
      err.statusCode = 400;
      throw err;
    }
    cleanedBuffers.push(cleaned);
  }

  // Upload all photos to Cloudinary; track public IDs so we can clean them up on failure.
  const uploadedPhotos = [];
  try {
    for (const buffer of cleanedBuffers) {
      const uploaded = await uploadMemberPhoto(buffer, "sammatham/photos");
      uploadedPhotos.push(uploaded);
    }
  } catch (uploadErr) {
    await Promise.all(uploadedPhotos.map((p) => deleteCloudinaryImage(p.publicId).catch(() => {})));
    throw uploadErr;
  }

  const passwordHash = await bcrypt.hash(fields.password, 12);
  const profileCode = generateProfileCode();
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    await conn.query(
      `INSERT INTO users
        (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, role, profile_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'user', ?)`,
      [
        fields.profileFor,
        fields.name,
        fields.gender,
        fields.dob,
        fields.religion,
        fields.mobile,
        fields.email,
        passwordHash,
        profileCode,
      ],
    );

    const [[createdUser]] = await conn.query(
      "SELECT id, name, gender, dob, religion, mobile, email, status, role, profile_code FROM users WHERE mobile = ? LIMIT 1",
      [fields.mobile],
    );

    await conn.query(
      `INSERT INTO profiles
        (user_id, height_cm, marital_status, mother_tongue, state, district, place, community, sub_community, education, occupation, star, rasi, about)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        createdUser.id,
        fields.heightCm ?? null,
        fields.maritalStatus || "Never married",
        fields.motherTongue || "Malayalam",
        fields.state || "Kerala",
        fields.district || "",
        fields.place || "",
        fields.community || "",
        fields.subCommunity || "",
        fields.education || "",
        fields.occupation || "",
        fields.star || "",
        fields.rasi || "",
        fields.about || null,
      ],
    );

    await conn.query("INSERT INTO user_settings (user_id) VALUES (?)", [createdUser.id]);

    for (let i = 0; i < uploadedPhotos.length; i++) {
      const photo = uploadedPhotos[i];
      await conn.query(
        `INSERT INTO photos (user_id, url, public_id, is_primary, status)
         VALUES (?, ?, ?, ?, 'pending')`,
        [createdUser.id, photo.url, photo.publicId, i === 0],
      );
    }

    await conn.commit();

    return {
      user: {
        id: String(createdUser.id),
        profileCode: createdUser.profile_code,
        name: createdUser.name,
        gender: createdUser.gender,
        dob: createdUser.dob,
        religion: createdUser.religion,
        mobile: createdUser.mobile,
        email: createdUser.email,
        status: createdUser.status,
        role: createdUser.role,
        avatarUrl: uploadedPhotos[0]?.url || null,
      },
      status: createdUser.status,
    };
  } catch (dbErr) {
    await conn.rollback();
    await Promise.all(uploadedPhotos.map((p) => deleteCloudinaryImage(p.publicId).catch(() => {})));

    if (dbErr?.code === "ER_DUP_ENTRY") {
      const err = new Error("This mobile number or email address is already registered.");
      err.statusCode = 409;
      throw err;
    }
    throw dbErr;
  } finally {
    conn.release();
  }
}

// Authenticates a member by mobile, email, or profile code and password.
export async function loginMember(identifier, password) {
  const clean = identifier.trim();
  const [[user]] = await pool.query(
    `SELECT id, name, gender, dob, religion, email, mobile, password_hash, status, role, profile_code
       FROM users
      WHERE email = ? OR mobile = ? OR profile_code = ?
      LIMIT 1`,
    [clean.toLowerCase(), clean, clean.toUpperCase()],
  );

  const hashToCheck = user ? user.password_hash : DUMMY_PASSWORD_HASH;
  const passwordMatches = await bcrypt.compare(password, hashToCheck);

  if (!user || !passwordMatches) {
    const err = new Error("Invalid email, mobile number, or password.");
    err.statusCode = 401;
    throw err;
  }

  if (user.role === "admin") {
    const err = new Error("Admin accounts cannot sign in on the member login page. Please use /admin/login.");
    err.statusCode = 403;
    throw err;
  }

  if (user.status === "suspended") {
    const err = new Error("Your account has been suspended. Please contact support.");
    err.statusCode = 403;
    throw err;
  }

  if (user.status === "deactivated") {
    const err = new Error("Your account is deactivated. Please contact support to reactivate.");
    err.statusCode = 403;
    throw err;
  }

  return {
    id: String(user.id),
    profileCode: user.profile_code,
    name: user.name,
    gender: user.gender,
    status: user.status,
    role: user.role,
  };
}

// Authenticates or creates a member account using mobile number and OTP (demo OTP 123456 until SMS is connected).
export async function otpLoginMember({ fullName, mobile, otp }) {
  const expectedOtp = process.env.DEMO_OTP || "123456";
  if (String(otp).trim() !== expectedOtp) {
    const err = new Error("That code is not correct. Please try again.");
    err.statusCode = 400;
    throw err;
  }

  const [[existing]] = await pool.query(
    `SELECT id, name, gender, status, role, profile_code
       FROM users
      WHERE mobile = ?
      LIMIT 1`,
    [mobile],
  );

  if (existing) {
    if (existing.role === "admin") {
      const err = new Error("Admin accounts cannot sign in on the member login page. Please use /admin/login.");
      err.statusCode = 403;
      throw err;
    }
    if (existing.status === "suspended" || existing.status === "deactivated") {
      const err = new Error("Your account is not active. Please contact support.");
      err.statusCode = 403;
      throw err;
    }
    const nextName = fullName && fullName.trim() ? fullName.trim() : existing.name;
    if (nextName !== existing.name) {
      await pool.query("UPDATE users SET name = ? WHERE id = ?", [nextName, existing.id]);
    }
    return {
      isNew: false,
      user: {
        id: String(existing.id),
        profileCode: existing.profile_code || "",
        name: nextName,
        gender: existing.gender,
        status: existing.status,
        role: existing.role,
      },
    };
  }

  // Create a new member record so they can immediately fill and save their profile.
  const profileCode = generateProfileCode();
  const placeholderEmail = `${mobile}@member.sammatham.in`;
  const randomPassHash = await bcrypt.hash(crypto.randomBytes(16).toString("hex"), 10);

  await pool.query(
    `INSERT INTO users
      (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, role, profile_code)
     VALUES ('Myself', ?, NULL, NULL, 'Hindu', ?, ?, ?, 'pending', 'user', ?)`,
    [fullName, mobile, placeholderEmail, randomPassHash, profileCode],
  );

  const [[created]] = await pool.query(
    "SELECT id, name, gender, status, role, profile_code FROM users WHERE mobile = ? LIMIT 1",
    [mobile],
  );

  await pool.query("INSERT IGNORE INTO profiles (user_id) VALUES (?)", [created.id]);
  await pool.query("INSERT IGNORE INTO user_settings (user_id) VALUES (?)", [created.id]);

  return {
    isNew: true,
    user: {
      id: String(created.id),
      profileCode: created.profile_code || "",
      name: created.name,
      gender: created.gender,
      status: created.status,
      role: created.role,
    },
  };
}

// Loads the signed-in member's summary, primary photo, premium status, and unread counts.
export async function getMemberSummary(userId) {
  const [[user]] = await pool.query(
    `SELECT u.id, u.profile_code, u.profile_for, u.name, u.gender, u.dob, u.religion,
            u.email, u.mobile, u.status, u.role, u.rejection_reason,
            p.district, p.place, p.community, p.education, p.occupation, p.about
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.id = ?
      LIMIT 1`,
    [userId],
  );

  if (!user) return null;

  const [[photo]] = await pool.query(
    "SELECT url FROM photos WHERE user_id = ? AND is_primary = TRUE ORDER BY id DESC LIMIT 1",
    [userId],
  );

  const [[sub]] = await pool.query(
    "SELECT id, plan_id, expires_at FROM subscriptions WHERE user_id = ? AND status = 'active' AND expires_at > NOW() LIMIT 1",
    [userId],
  );

  const [[notifCount]] = await pool.query(
    "SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND read_at IS NULL",
    [userId],
  );

  const [[msgCount]] = await pool.query(
    `SELECT COUNT(*) AS cnt
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
      WHERE (c.user_a = ? OR c.user_b = ?) AND m.sender_id != ? AND m.read_at IS NULL`,
    [userId, userId, userId],
  );

  const checks = [
    Boolean(user.name),
    Boolean(user.dob),
    Boolean(user.religion),
    Boolean(user.district),
    Boolean(user.education),
    Boolean(user.occupation),
    Boolean(user.about),
    Boolean(photo?.url),
  ];
  const profileCompletion = Math.round((checks.filter(Boolean).length / checks.length) * 100);

  return {
    id: String(user.id),
    profileCode: user.profile_code,
    profileFor: user.profile_for,
    name: user.name,
    gender: user.gender,
    dob: user.dob,
    religion: user.religion,
    email: user.email,
    mobile: user.mobile,
    status: user.status,
    rejectionReason: user.rejection_reason || null,
    role: user.role,
    avatarUrl: photo?.url || null,
    profileCompletion,
    isPremium: Boolean(sub),
    planId: sub?.plan_id || null,
    unreadMessages: Number(msgCount?.cnt || 0),
    unreadNotifications: Number(notifCount?.cnt || 0),
  };
}

// Generates a 30-minute password reset token, stores only its SHA-256 hash, and emails the link.
export async function requestPasswordReset(email) {
  const cleanEmail = email.trim().toLowerCase();
  const [[user]] = await pool.query(
    "SELECT id, email, status FROM users WHERE email = ? LIMIT 1",
    [cleanEmail],
  );

  // Do nothing if user does not exist or is suspended, so responses never leak account existence.
  if (!user || user.status === "suspended") {
    return;
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

  await pool.query(
    `INSERT INTO password_resets (user_id, token_hash, expires_at)
     VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 30 MINUTE))`,
    [user.id, tokenHash],
  );

  const resetLink = `${env.FRONTEND_ORIGIN}/reset-password?token=${rawToken}`;
  await sendPasswordResetEmail(user.email, resetLink);
}

// Validates a password reset token, updates the user's password, and marks the token as used.
export async function resetPasswordWithToken(rawToken, newPassword) {
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

  const [[record]] = await pool.query(
    `SELECT id, user_id
       FROM password_resets
      WHERE token_hash = ? AND used_at IS NULL AND expires_at > NOW()
      LIMIT 1`,
    [tokenHash],
  );

  if (!record) {
    const err = new Error("Reset link is invalid or has expired.");
    err.statusCode = 400;
    throw err;
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("UPDATE users SET password_hash = ? WHERE id = ?", [
      passwordHash,
      record.user_id,
    ]);
    await conn.query("UPDATE password_resets SET used_at = NOW() WHERE id = ?", [record.id]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
