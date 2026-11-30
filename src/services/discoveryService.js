import { pool } from "../config/db.js";
import { calculateAge } from "./authService.js";
import { createNotification } from "./notificationService.js";
import { getOppositeGender } from "../utils/gender.js";
import {
  computeMatchScore,
  formatMemberCard,
  hasAcceptedInterest,
  isBlockedBetween,
  isPremiumUser,
} from "../utils/memberCard.js";
import { calculatePorutham } from "../utils/porutham.js";

// Loads a single member's profile, enforcing opposite-gender, approved, and non-blocked rules.
export async function getMemberDetail(viewer, targetId) {
  if (String(viewer.id) === String(targetId)) {
    const err = new Error("Use GET /api/profile to view your own profile.");
    err.statusCode = 400;
    throw err;
  }

  const oppositeGender = getOppositeGender(viewer.gender);

  const [[target]] = await pool.query(
    `SELECT u.id, u.profile_code, u.profile_for, u.name, u.gender, u.dob, u.religion,
            u.mobile, u.email, u.status, u.created_at,
            p.height_cm, p.marital_status, p.mother_tongue, p.state, p.district, p.place,
            p.pincode, p.house_name, p.landmark, p.map_link, p.address_visibility,
            p.community, p.sub_community, p.education, p.college, p.occupation, p.employer,
            p.income, p.work_location, p.father_occupation, p.mother_occupation, p.siblings,
            p.family_type, p.family_status, p.star, p.rasi, p.dosham, p.time_of_birth,
            p.place_of_birth, p.diet, p.smoking, p.drinking, p.about,
            COALESCE(us.hide_profile, FALSE) AS hide_profile,
            COALESCE(us.notify_profile_views, TRUE) AS notify_profile_views
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN user_settings us ON us.user_id = u.id
      WHERE u.id = ? AND u.role = 'user'
      LIMIT 1`,
    [targetId],
  );

  // Return 404 for missing, unapproved, hidden, or same-gender profiles without leaking existence.
  if (
    !target ||
    target.status !== "approved" ||
    Number(target.hide_profile) === 1 ||
    target.gender !== oppositeGender
  ) {
    const err = new Error("Member profile not found.");
    err.statusCode = 404;
    throw err;
  }

  if (await isBlockedBetween(viewer.id, target.id)) {
    const err = new Error("Member profile not found.");
    err.statusCode = 404;
    throw err;
  }

  // Record the view and notify the owner at most once per 24 hours per viewer.
  // Never fail the profile response if view tracking or notification delivery errors.
  try {
    const [[recentView]] = await pool.query(
      `SELECT id FROM profile_views
        WHERE viewer_id = ? AND viewed_user_id = ?
          AND created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
        LIMIT 1`,
      [viewer.id, target.id],
    );

    if (!recentView) {
      await pool.query(
        "INSERT INTO profile_views (viewer_id, viewed_user_id) VALUES (?, ?)",
        [viewer.id, target.id],
      );

      if (Number(target.notify_profile_views) === 1) {
        const firstName = String(viewer.name || "Someone").trim().split(/\s+/)[0] || "Someone";
        await createNotification({
          userId: target.id,
          kind: "profile_view",
          title: "Someone viewed your profile",
          body: `${firstName} viewed your profile`,
          link: `/profile/${viewer.id}`,
        });
      }
    }
  } catch (err) {
    console.error("Failed to record profile view or send notification:", err.message);
  }

  const [photos] = await pool.query(
    "SELECT id, url, is_primary FROM photos WHERE user_id = ? AND status != 'rejected' ORDER BY is_primary DESC, id ASC",
    [target.id],
  );

  const [[idDoc]] = await pool.query(
    "SELECT id FROM id_documents WHERE user_id = ? AND status = 'approved' LIMIT 1",
    [target.id],
  );

  const [[shortlisted]] = await pool.query(
    "SELECT id FROM shortlists WHERE user_id = ? AND target_user_id = ? LIMIT 1",
    [viewer.id, target.id],
  );

  const [[interestRow]] = await pool.query(
    `SELECT id, sender_id, status FROM interests
      WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
      ORDER BY id DESC LIMIT 1`,
    [viewer.id, target.id, target.id, viewer.id],
  );

  // Contact & address details require BOTH premium subscription AND accepted interest.
  const viewerIsPremium = await isPremiumUser(viewer.id);
  const interestAccepted = await hasAcceptedInterest(viewer.id, target.id);
  const canSeeContact = viewerIsPremium && interestAccepted;

  // Compute the exact same 10-Porutham score as GET /api/horoscope/match/:memberId.
  const [[viewerProfile]] = await pool.query(
    "SELECT star, rasi FROM profiles WHERE user_id = ? LIMIT 1",
    [viewer.id],
  );
  const bride = viewer.gender === "female"
    ? { star: viewerProfile?.star, rasi: viewerProfile?.rasi }
    : { star: target.star, rasi: target.rasi };
  const groom = viewer.gender === "male"
    ? { star: viewerProfile?.star, rasi: viewerProfile?.rasi }
    : { star: target.star, rasi: target.rasi };
  const horoscope = calculatePorutham({
    brideStar: bride.star,
    brideRasi: bride.rasi,
    groomStar: groom.star,
    groomRasi: groom.rasi,
  });

  return {
    id: String(target.id),
    profileCode: target.profile_code || "",
    profileFor: target.profile_for,
    name: target.name,
    gender: target.gender,
    age: calculateAge(target.dob),
    religion: target.religion,
    community: target.community || "",
    subCommunity: target.sub_community || "",
    heightCm: target.height_cm ? Number(target.height_cm) : null,
    maritalStatus: target.marital_status || "Never married",
    motherTongue: target.mother_tongue || "Malayalam",
    state: target.state || "Kerala",
    district: target.district || "",
    place: target.place || "",
    education: target.education || "",
    college: target.college || "",
    occupation: target.occupation || "",
    employer: target.employer || "",
    income: target.income || "",
    workLocation: target.work_location || "",
    fatherOccupation: target.father_occupation || "",
    motherOccupation: target.mother_occupation || "",
    siblings: target.siblings || "",
    familyType: target.family_type || "Nuclear",
    familyStatus: target.family_status || "Middle class",
    star: target.star || "",
    rasi: target.rasi || "",
    dosham: target.dosham || "No dosham",
    timeOfBirth: target.time_of_birth || "",
    placeOfBirth: target.place_of_birth || "",
    diet: target.diet || "Vegetarian",
    smoking: target.smoking || "No",
    drinking: target.drinking || "No",
    about: target.about || "",
    idVerified: Boolean(idDoc),
    photos: photos.map((p) => ({
      id: String(p.id),
      url: p.url,
      isPrimary: Boolean(p.is_primary),
    })),
    isShortlisted: Boolean(shortlisted),
    interest: interestRow
      ? {
          id: String(interestRow.id),
          status: interestRow.status,
          direction: String(interestRow.sender_id) === String(viewer.id) ? "sent" : "received",
        }
      : null,
    contactUnlocked: canSeeContact,
    horoscope,
    contact: canSeeContact
      ? {
          mobile: target.mobile,
          email: target.email,
          houseName: target.house_name || "",
          landmark: target.landmark || "",
          pincode: target.pincode || "",
          mapLink: target.map_link || "",
        }
      : null,
  };
}

// Loads the signed-in member's partner preferences (returning defaults if none saved yet).
export async function getPreferences(userId) {
  const [[row]] = await pool.query(
    "SELECT * FROM partner_preferences WHERE user_id = ? LIMIT 1",
    [userId],
  );

  if (!row) {
    return {
      ageMin: 21,
      ageMax: 35,
      heightMin: 145,
      heightMax: 190,
      religion: "",
      community: "",
      districts: [],
      education: "",
      maritalStatus: "Never married",
      diet: "",
      dosham: "",
    };
  }

  const districts = Array.isArray(row.districts)
    ? row.districts
    : typeof row.districts === "string"
      ? JSON.parse(row.districts || "[]")
      : [];

  return {
    ageMin: Number(row.age_min),
    ageMax: Number(row.age_max),
    heightMin: Number(row.height_min),
    heightMax: Number(row.height_max),
    religion: row.religion || "",
    community: row.community || "",
    districts,
    education: row.education || "",
    maritalStatus: row.marital_status || "Never married",
    diet: row.diet || "",
    dosham: row.dosham || "",
  };
}

// Saves or updates the signed-in member's partner preferences.
export async function savePreferences(userId, data) {
  await pool.query(
    `INSERT INTO partner_preferences
      (user_id, age_min, age_max, height_min, height_max, religion, community, districts, education, marital_status, diet, dosham)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       age_min = VALUES(age_min),
       age_max = VALUES(age_max),
       height_min = VALUES(height_min),
       height_max = VALUES(height_max),
       religion = VALUES(religion),
       community = VALUES(community),
       districts = VALUES(districts),
       education = VALUES(education),
       marital_status = VALUES(marital_status),
       diet = VALUES(diet),
       dosham = VALUES(dosham)`,
    [
      userId,
      data.ageMin,
      data.ageMax,
      data.heightMin,
      data.heightMax,
      data.religion || "",
      data.community || "",
      JSON.stringify(data.districts || []),
      data.education || "",
      data.maritalStatus || "",
      data.diet || "",
      data.dosham || "",
    ],
  );

  return getPreferences(userId);
}

// Returns paginated opposite-gender approved matches ordered by preference match score.
export async function getRecommendedMatches(viewer, page = 1, limit = 12) {
  const oppositeGender = getOppositeGender(viewer.gender);
  const [[prefs]] = await pool.query(
    "SELECT * FROM partner_preferences WHERE user_id = ? LIMIT 1",
    [viewer.id],
  );

  const [rows] = await pool.query(
    `SELECT u.id, u.profile_code, u.name, u.gender, u.dob, u.religion, u.created_at,
            p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
            p.education, p.occupation, p.star, p.rasi, p.diet, p.dosham,
            (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS avatar_url
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN user_settings us ON us.user_id = u.id
      WHERE u.role = 'user'
        AND u.status = 'approved'
        AND u.gender = ?
        AND u.id != ?
        AND COALESCE(us.hide_profile, FALSE) = FALSE
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
           WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
      ORDER BY u.created_at DESC
      LIMIT 300`,
    [oppositeGender, viewer.id, viewer.id, viewer.id],
  );

  const scored = rows
    .map((r) => formatMemberCard(r, { matchScore: computeMatchScore(r, prefs) }))
    .sort((a, b) => b.matchScore - a.matchScore);

  const total = scored.length;
  const start = (page - 1) * limit;
  const items = scored.slice(start, start + limit);

  return {
    matches: items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

// Searches opposite-gender approved members with dynamic parameterized filters, sorting, and pagination.
export async function searchMembers(viewer, filters) {
  const oppositeGender = getOppositeGender(viewer.gender);
  const where = [
    "u.role = 'user'",
    "u.status = 'approved'",
    "u.gender = ?",
    "u.id != ?",
    "COALESCE(us.hide_profile, FALSE) = FALSE",
    `NOT EXISTS (
       SELECT 1 FROM blocks b
        WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
           OR (b.blocker_id = u.id AND b.blocked_id = ?)
     )`,
  ];
  const params = [oppositeGender, viewer.id, viewer.id, viewer.id];

  if (filters.q) {
    const like = `%${filters.q}%`;
    where.push("(u.name LIKE ? OR p.place LIKE ? OR p.occupation LIKE ? OR p.education LIKE ?)");
    params.push(like, like, like, like);
  }
  if (filters.ageMin) {
    where.push("u.dob <= DATE_SUB(CURDATE(), INTERVAL ? YEAR)");
    params.push(filters.ageMin);
  }
  if (filters.ageMax) {
    where.push("u.dob >= DATE_SUB(CURDATE(), INTERVAL ? YEAR)");
    params.push(filters.ageMax + 1);
  }
  if (filters.heightMin) {
    where.push("p.height_cm >= ?");
    params.push(filters.heightMin);
  }
  if (filters.heightMax) {
    where.push("p.height_cm <= ?");
    params.push(filters.heightMax);
  }
  if (filters.religion) {
    where.push("u.religion = ?");
    params.push(filters.religion);
  }
  if (filters.community) {
    where.push("p.community LIKE ?");
    params.push(`%${filters.community}%`);
  }
  if (filters.district) {
    where.push("p.district = ?");
    params.push(filters.district);
  }
  if (filters.state) {
    where.push("p.state = ?");
    params.push(filters.state);
  }
  if (filters.maritalStatus) {
    where.push("p.marital_status = ?");
    params.push(filters.maritalStatus);
  }
  if (filters.education) {
    where.push("p.education LIKE ?");
    params.push(`%${filters.education}%`);
  }
  if (filters.occupation) {
    where.push("p.occupation LIKE ?");
    params.push(`%${filters.occupation}%`);
  }
  if (filters.diet) {
    where.push("p.diet = ?");
    params.push(filters.diet);
  }
  if (filters.star) {
    where.push("p.star = ?");
    params.push(filters.star);
  }
  if (filters.rasi) {
    where.push("p.rasi = ?");
    params.push(filters.rasi);
  }
  if (filters.dosham) {
    where.push("p.dosham = ?");
    params.push(filters.dosham);
  }
  if (filters.hasPhoto) {
    where.push("EXISTS (SELECT 1 FROM photos ph WHERE ph.user_id = u.id AND ph.status != 'rejected')");
  }

  const orderMap = {
    newest: "u.created_at DESC",
    age_asc: "u.dob DESC",
    age_desc: "u.dob ASC",
    height_desc: "p.height_cm DESC",
  };
  const orderBy = orderMap[filters.sort] || orderMap.newest;

  const whereSql = where.join(" AND ");
  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN user_settings us ON us.user_id = u.id
      WHERE ${whereSql}`,
    params,
  );

  const total = Number(countRow?.total || 0);
  const offset = (filters.page - 1) * filters.limit;

  const [rows] = await pool.query(
    `SELECT u.id, u.profile_code, u.name, u.gender, u.dob, u.religion,
            p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
            p.education, p.occupation, p.star, p.rasi,
            (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS avatar_url
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN user_settings us ON us.user_id = u.id
      WHERE ${whereSql}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?`,
    [...params, filters.limit, offset],
  );

  return {
    results: rows.map((r) => formatMemberCard(r)),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.limit)),
    },
  };
}

// Looks up a single opposite-gender approved member by their Manasammatham profile code (e.g. SM100001).
export async function searchByProfileCode(viewer, profileCode) {
  const cleanCode = profileCode.trim().toUpperCase();
  const oppositeGender = getOppositeGender(viewer.gender);

  const [[row]] = await pool.query(
    `SELECT u.id, u.profile_code, u.name, u.gender, u.dob, u.religion,
            p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
            p.education, p.occupation, p.star, p.rasi,
            (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS avatar_url
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN user_settings us ON us.user_id = u.id
      WHERE u.profile_code = ?
        AND u.role = 'user'
        AND u.status = 'approved'
        AND u.gender = ?
        AND COALESCE(us.hide_profile, FALSE) = FALSE
      LIMIT 1`,
    [cleanCode, oppositeGender],
  );

  if (!row || (await isBlockedBetween(viewer.id, row.id))) {
    const err = new Error("No matching profile found for that ID.");
    err.statusCode = 404;
    throw err;
  }

  return formatMemberCard(row);
}

// Lists saved search presets owned by the signed-in member.
export async function listSavedSearches(userId) {
  const [rows] = await pool.query(
    "SELECT id, name, filters_json, created_at FROM saved_searches WHERE user_id = ? ORDER BY created_at DESC",
    [userId],
  );
  return rows.map((r) => ({
    id: String(r.id),
    name: r.name,
    filters: typeof r.filters_json === "string" ? JSON.parse(r.filters_json) : r.filters_json,
    createdAt: r.created_at,
  }));
}

// Creates a new saved search preset for the signed-in member.
export async function createSavedSearch(userId, name, filters) {
  await pool.query(
    "INSERT INTO saved_searches (user_id, name, filters_json) VALUES (?, ?, ?)",
    [userId, name, JSON.stringify(filters)],
  );
  const [[created]] = await pool.query(
    "SELECT id, name, filters_json, created_at FROM saved_searches WHERE user_id = ? ORDER BY id DESC LIMIT 1",
    [userId],
  );
  return {
    id: String(created.id),
    name: created.name,
    filters:
      typeof created.filters_json === "string"
        ? JSON.parse(created.filters_json)
        : created.filters_json,
    createdAt: created.created_at,
  };
}

// Deletes a saved search preset owned by the signed-in member.
export async function deleteSavedSearch(userId, searchId) {
  const [result] = await pool.query(
    "DELETE FROM saved_searches WHERE id = ? AND user_id = ?",
    [searchId, userId],
  );
  if (result.affectedRows === 0) {
    const err = new Error("Saved search not found.");
    err.statusCode = 404;
    throw err;
  }
}

// Lists recent profile viewers (7 or 30 days): full cards for premium members, masked for free members.
export async function getProfileViewers(userId, days = 7) {
  const windowDays = days === 30 ? 30 : 7;
  const premium = await isPremiumUser(userId);

  const [rows] = await pool.query(
    `SELECT v.viewer_id, MAX(v.created_at) AS viewed_at,
            u.id, u.profile_code, u.name, u.gender, u.dob, u.religion,
            p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
            p.education, p.occupation, p.star, p.rasi,
            (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS avatar_url
       FROM profile_views v
       JOIN users u ON u.id = v.viewer_id
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE v.viewed_user_id = ?
        AND v.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
        AND u.status = 'approved'
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
           WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
      GROUP BY v.viewer_id, u.id, u.profile_code, u.name, u.gender, u.dob, u.religion,
               p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
               p.education, p.occupation, p.star, p.rasi
      ORDER BY viewed_at DESC
      LIMIT 100`,
    [userId, windowDays, userId, userId],
  );

  if (premium) {
    return {
      isPremium: true,
      days: windowDays,
      count: rows.length,
      viewers: rows.map((r) => formatMemberCard(r, { viewedAt: r.viewed_at, masked: false })),
    };
  }

  return {
    isPremium: false,
    days: windowDays,
    count: rows.length,
    viewers: rows.map((r) => ({
      id: null,
      name: "Manasammatham Member",
      district: r.district || "Kerala",
      viewedAt: r.viewed_at,
      masked: true,
    })),
  };
}
