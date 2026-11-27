import { pool } from "../config/db.js";
import { calculateAge } from "../services/authService.js";

// Returns true if the given user currently has an active, non-expired premium subscription.
export async function isPremiumUser(userId) {
  const [[sub]] = await pool.query(
    `SELECT id FROM subscriptions
      WHERE user_id = ? AND status = 'active' AND expires_at > NOW()
      LIMIT 1`,
    [userId],
  );
  return Boolean(sub);
}

// Returns true if either user has blocked the other.
export async function isBlockedBetween(userA, userB) {
  const [[row]] = await pool.query(
    `SELECT id FROM blocks
      WHERE (blocker_id = ? AND blocked_id = ?)
         OR (blocker_id = ? AND blocked_id = ?)
      LIMIT 1`,
    [userA, userB, userB, userA],
  );
  return Boolean(row);
}

// Returns true if there is an accepted interest between the two users in either direction.
export async function hasAcceptedInterest(userA, userB) {
  const [[row]] = await pool.query(
    `SELECT id FROM interests
      WHERE status = 'accepted'
        AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
      LIMIT 1`,
    [userA, userB, userB, userA],
  );
  return Boolean(row);
}

// Formats a joined user + profile + primary photo row into a public member card.
export function formatMemberCard(row, extra = {}) {
  return {
    id: String(row.id),
    profileCode: row.profile_code || "",
    name: row.name,
    gender: row.gender,
    age: calculateAge(row.dob),
    religion: row.religion || "",
    community: row.community || "",
    heightCm: row.height_cm ? Number(row.height_cm) : null,
    maritalStatus: row.marital_status || "Never married",
    district: row.district || "",
    place: row.place || "",
    state: row.state || "Kerala",
    education: row.education || "",
    occupation: row.occupation || "",
    star: row.star || "",
    rasi: row.rasi || "",
    avatarUrl: row.avatar_url || null,
    ...extra,
  };
}

// Computes a 0-100 preference match score between a candidate row and the viewer's partner preferences.
export function computeMatchScore(candidate, prefs) {
  if (!prefs) return 50;

  let earned = 0;
  let total = 0;

  const age = calculateAge(candidate.dob);
  total += 20;
  if (age >= prefs.age_min && age <= prefs.age_max) earned += 20;

  if (candidate.height_cm) {
    total += 10;
    if (candidate.height_cm >= prefs.height_min && candidate.height_cm <= prefs.height_max) {
      earned += 10;
    }
  }

  if (prefs.religion) {
    total += 20;
    if ((candidate.religion || "").toLowerCase() === prefs.religion.toLowerCase()) earned += 20;
  }

  if (prefs.community) {
    total += 15;
    if ((candidate.community || "").toLowerCase() === prefs.community.toLowerCase()) earned += 15;
  }

  const preferredDistricts = Array.isArray(prefs.districts)
    ? prefs.districts
    : typeof prefs.districts === "string"
      ? JSON.parse(prefs.districts || "[]")
      : [];
  if (preferredDistricts.length > 0) {
    total += 15;
    const lower = preferredDistricts.map((d) => String(d).toLowerCase());
    if (lower.includes((candidate.district || "").toLowerCase())) earned += 15;
  }

  if (prefs.marital_status) {
    total += 10;
    if ((candidate.marital_status || "").toLowerCase() === prefs.marital_status.toLowerCase()) {
      earned += 10;
    }
  }

  if (prefs.diet) {
    total += 5;
    if ((candidate.diet || "").toLowerCase() === prefs.diet.toLowerCase()) earned += 5;
  }

  if (prefs.dosham) {
    total += 5;
    if ((candidate.dosham || "").toLowerCase() === prefs.dosham.toLowerCase()) earned += 5;
  }

  return total === 0 ? 50 : Math.round((earned / total) * 100);
}
