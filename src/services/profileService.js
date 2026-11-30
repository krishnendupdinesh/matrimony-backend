import { pool } from "../config/db.js";
import {
  deleteCloudinaryImage,
  isCloudinaryConfigured,
  uploadMemberPhoto,
  uploadPrivateDocument,
} from "../config/cloudinary.js";
import { processImageBuffer } from "../utils/image.js";

const MAX_PHOTOS = 5;

// Idempotently ensures staff-edit and horoscope columns exist on profiles at startup.
export async function ensureProfileStaffSchema() {
  const statements = [
    "ALTER TABLE profiles ADD COLUMN edited_by_staff_at TIMESTAMP NULL",
    "ALTER TABLE profiles ADD COLUMN edited_by_staff_id BIGINT NULL",
    "ALTER TABLE profiles ADD COLUMN horoscope_url VARCHAR(500) NULL",
    "ALTER TABLE profiles ADD COLUMN horoscope_public_id VARCHAR(255) NULL",
  ];
  for (const sql of statements) {
    try {
      await pool.query(sql);
    } catch (err) {
      if (err?.code !== "ER_DUP_FIELDNAME") {
        console.error("Profile staff schema warning:", err?.message || err);
      }
    }
  }
}

// Loads the signed-in member's complete profile, photos, ID document status, and pending edit requests.
export async function getOwnProfile(userId) {
  const [[user]] = await pool.query(
    `SELECT u.id, u.profile_code, u.profile_for, u.name, u.gender, DATE_FORMAT(u.dob, '%Y-%m-%d') AS dob, u.religion,
            u.mobile, u.email, u.status, u.rejection_reason, u.created_at,
            p.height_cm, p.body_type, p.marital_status, p.mother_tongue, p.state, p.district, p.place,
            p.pincode, p.house_name, p.landmark, p.map_link, p.address_visibility,
            p.community, p.sub_community, p.education, p.college, p.occupation, p.employer,
            p.income, p.work_location, p.father_occupation, p.mother_occupation, p.siblings,
            p.family_type, p.family_status, p.star, p.rasi, p.dosham, p.time_of_birth,
            p.place_of_birth, p.diet, p.smoking, p.drinking, p.about,
            p.edited_by_staff_at, p.horoscope_url
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.id = ?
      LIMIT 1`,
    [userId],
  );

  if (!user) return null;

  const [photos] = await pool.query(
    "SELECT id, url, public_id, is_primary, status FROM photos WHERE user_id = ? ORDER BY is_primary DESC, id ASC",
    [userId],
  );

  const [[idDoc]] = await pool.query(
    "SELECT id, status, reviewed_at FROM id_documents WHERE user_id = ? ORDER BY id DESC LIMIT 1",
    [userId],
  );

  const [pendingEdits] = await pool.query(
    "SELECT id, changes_json, status, created_at FROM profile_edit_requests WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC",
    [userId],
  );

  return {
    id: String(user.id),
    profileCode: user.profile_code || "",
    status: user.status,
    rejectionReason: user.rejection_reason || null,
    profileFor: user.profile_for,
    name: user.name,
    gender: user.gender || "",
    dob: user.dob || "",
    religion: user.religion,
    mobile: user.mobile,
    email: user.email,
    heightCm: user.height_cm ? Number(user.height_cm) : null,
    bodyType: user.body_type || "",
    maritalStatus: user.marital_status || "Never married",
    motherTongue: user.mother_tongue || "Malayalam",
    state: user.state || "Kerala",
    district: user.district || "",
    place: user.place || "",
    pincode: user.pincode || "",
    houseName: user.house_name || "",
    landmark: user.landmark || "",
    mapLink: user.map_link || "",
    addressVisibility: user.address_visibility || "Accepted matches only",
    community: user.community || "",
    subCommunity: user.sub_community || "",
    education: user.education || "",
    college: user.college || "",
    occupation: user.occupation || "",
    employer: user.employer || "",
    income: user.income || "",
    workLocation: user.work_location || "",
    fatherOccupation: user.father_occupation || "",
    motherOccupation: user.mother_occupation || "",
    siblings: user.siblings || "",
    familyType: user.family_type || "Nuclear",
    familyStatus: user.family_status || "Middle class",
    star: user.star || "",
    rasi: user.rasi || "",
    dosham: user.dosham || "No dosham",
    timeOfBirth: user.time_of_birth || "",
    placeOfBirth: user.place_of_birth || "",
    diet: user.diet || "Vegetarian",
    smoking: user.smoking || "No",
    drinking: user.drinking || "No",
    about: user.about || "",
    editedByStaffAt: user.edited_by_staff_at || null,
    horoscopeUrl: user.horoscope_url || null,
    photos: photos.map((p) => ({
      id: String(p.id),
      url: p.url,
      isPrimary: Boolean(p.is_primary),
      status: p.status,
    })),
    idVerification: idDoc
      ? { id: String(idDoc.id), status: idDoc.status, reviewedAt: idDoc.reviewed_at }
      : { status: "not_submitted" },
    pendingEditRequests: pendingEdits.map((e) => ({
      id: String(e.id),
      changes: typeof e.changes_json === "string" ? JSON.parse(e.changes_json) : e.changes_json,
      status: e.status,
      createdAt: e.created_at,
    })),
  };
}

// Updates editable profile fields and queues sensitive changes (name, dob, gender) for admin review.
export async function updateOwnProfile(userId, data) {
  const [[current]] = await pool.query(
    "SELECT name, dob, gender, email, profile_for, religion, status FROM users WHERE id = ? LIMIT 1",
    [userId],
  );
  if (!current) {
    const err = new Error("User not found.");
    err.statusCode = 404;
    throw err;
  }

  // Validate and check uniqueness when the member enters or updates their email address.
  let nextEmail = current.email;
  if (data.email && data.email !== current.email) {
    const [[existingEmail]] = await pool.query(
      "SELECT id FROM users WHERE email = ? AND id != ? LIMIT 1",
      [data.email, userId],
    );
    if (existingEmail) {
      const err = new Error("That email address is already registered to another account.");
      err.statusCode = 409;
      throw err;
    }
    nextEmail = data.email;
  }

  // Detect sensitive field changes that require admin review (only once account is approved).
  const currentDob =
    current.dob instanceof Date ? current.dob.toISOString().slice(0, 10) : String(current.dob).slice(0, 10);
  const sensitiveChanges = {};

  // Gender can only be set once if it is currently NULL (e.g. brand-new OTP signup); once set it is locked.
  const nextGender = current.gender || data.gender || null;

  if (current.status === "approved") {
    if (data.name && data.name !== current.name) {
      sensitiveChanges.name = { before: current.name, after: data.name };
    }
    if (data.dob && data.dob !== currentDob) {
      sensitiveChanges.dob = { before: currentDob, after: data.dob };
    }

    if (Object.keys(sensitiveChanges).length > 0) {
      await pool.query(
        "INSERT INTO profile_edit_requests (user_id, changes_json, status) VALUES (?, ?, 'pending')",
        [userId, JSON.stringify(sensitiveChanges)],
      );
    }

    // Update non-sensitive user fields (gender is never changed once already set).
    const nextProfileFor = data.profileFor || current.profile_for;
    const nextReligion = data.religion || current.religion;
    await pool.query("UPDATE users SET profile_for = ?, religion = ?, gender = ?, email = ? WHERE id = ?", [
      nextProfileFor,
      nextReligion,
      nextGender,
      nextEmail,
      userId,
    ]);
  } else {
    // Pending / new accounts can set name, dob, email, and initial gender (only if currently unset).
    await pool.query(
      "UPDATE users SET name = ?, dob = ?, gender = ?, email = ?, profile_for = ?, religion = ? WHERE id = ?",
      [
        data.name || current.name,
        data.dob || currentDob,
        nextGender,
        nextEmail,
        data.profileFor || current.profile_for,
        data.religion || current.religion,
        userId,
      ],
    );
  }

  // Load existing profile so partial updates never wipe omitted fields.
  const [[existingProfile]] = await pool.query(
    "SELECT * FROM profiles WHERE user_id = ? LIMIT 1",
    [userId],
  );
  const p = existingProfile || {};

  // Upsert the profiles row.
  await pool.query(
    `INSERT INTO profiles
      (user_id, height_cm, body_type, marital_status, mother_tongue, state, district, place, pincode,
       house_name, landmark, map_link, address_visibility, community, sub_community,
       education, college, occupation, employer, income, work_location,
       father_occupation, mother_occupation, siblings, family_type, family_status,
       star, rasi, dosham, time_of_birth, place_of_birth, diet, smoking, drinking, about)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       height_cm = VALUES(height_cm),
       body_type = VALUES(body_type),
       marital_status = VALUES(marital_status),
       mother_tongue = VALUES(mother_tongue),
       state = VALUES(state),
       district = VALUES(district),
       place = VALUES(place),
       pincode = VALUES(pincode),
       house_name = VALUES(house_name),
       landmark = VALUES(landmark),
       map_link = VALUES(map_link),
       address_visibility = VALUES(address_visibility),
       community = VALUES(community),
       sub_community = VALUES(sub_community),
       education = VALUES(education),
       college = VALUES(college),
       occupation = VALUES(occupation),
       employer = VALUES(employer),
       income = VALUES(income),
       work_location = VALUES(work_location),
       father_occupation = VALUES(father_occupation),
       mother_occupation = VALUES(mother_occupation),
       siblings = VALUES(siblings),
       family_type = VALUES(family_type),
       family_status = VALUES(family_status),
       star = VALUES(star),
       rasi = VALUES(rasi),
       dosham = VALUES(dosham),
       time_of_birth = VALUES(time_of_birth),
       place_of_birth = VALUES(place_of_birth),
       diet = VALUES(diet),
       smoking = VALUES(smoking),
       drinking = VALUES(drinking),
       about = VALUES(about)`,
    [
      userId,
      data.heightCm ?? p.height_cm ?? null,
      data.bodyType ?? p.body_type ?? "",
      data.maritalStatus ?? p.marital_status ?? "Never married",
      data.motherTongue ?? p.mother_tongue ?? "Malayalam",
      data.state ?? p.state ?? "Kerala",
      data.district ?? p.district ?? "",
      data.place ?? p.place ?? "",
      data.pincode ?? p.pincode ?? "",
      data.houseName ?? p.house_name ?? "",
      data.landmark ?? p.landmark ?? "",
      data.mapLink ?? p.map_link ?? "",
      data.addressVisibility ?? p.address_visibility ?? "Accepted matches only",
      data.community ?? p.community ?? "",
      data.subCommunity ?? p.sub_community ?? "",
      data.education ?? p.education ?? "",
      data.college ?? p.college ?? "",
      data.occupation ?? p.occupation ?? "",
      data.employer ?? p.employer ?? "",
      data.income ?? p.income ?? "",
      data.workLocation ?? p.work_location ?? "",
      data.fatherOccupation ?? p.father_occupation ?? "",
      data.motherOccupation ?? p.mother_occupation ?? "",
      data.siblings ?? p.siblings ?? "",
      data.familyType ?? p.family_type ?? "Nuclear",
      data.familyStatus ?? p.family_status ?? "Middle class",
      data.star ?? p.star ?? "",
      data.rasi ?? p.rasi ?? "",
      data.dosham ?? p.dosham ?? "No dosham",
      data.timeOfBirth ?? p.time_of_birth ?? "",
      data.placeOfBirth ?? p.place_of_birth ?? "",
      data.diet ?? p.diet ?? "Vegetarian",
      data.smoking ?? p.smoking ?? "No",
      data.drinking ?? p.drinking ?? "No",
      data.about ?? p.about ?? null,
    ],
  );

  const profile = await getOwnProfile(userId);
  return {
    profile,
    queuedForAdminReview: Object.keys(sensitiveChanges),
  };
}

// Uploads 1 to 5 additional member photos to Cloudinary while enforcing the 5-photo total limit.
export async function addMemberPhotos(userId, files, { autoApprove = false } = {}) {
  if (!files || files.length === 0) {
    const err = new Error("Please choose at least one photo to upload.");
    err.statusCode = 400;
    throw err;
  }

  if (!isCloudinaryConfigured()) {
    const err = new Error("Photo storage (Cloudinary) is not configured yet.");
    err.statusCode = 503;
    throw err;
  }

  const [existing] = await pool.query(
    "SELECT id, is_primary FROM photos WHERE user_id = ?",
    [userId],
  );
  if (existing.length + files.length > MAX_PHOTOS) {
    const err = new Error(`You can have at most ${MAX_PHOTOS} photos on your profile.`);
    err.statusCode = 400;
    throw err;
  }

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

  const uploaded = [];
  try {
    for (const buffer of cleanedBuffers) {
      const item = await uploadMemberPhoto(buffer, "sammatham/photos");
      uploaded.push(item);
    }
  } catch (err) {
    await Promise.all(uploaded.map((p) => deleteCloudinaryImage(p.publicId).catch(() => {})));
    throw err;
  }

  const hasPrimary = existing.some((p) => Boolean(p.is_primary));
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (let i = 0; i < uploaded.length; i++) {
      const isPrimary = !hasPrimary && i === 0;
      const photoStatus = autoApprove ? "approved" : "pending";
      await conn.query(
        "INSERT INTO photos (user_id, url, public_id, is_primary, status) VALUES (?, ?, ?, ?, ?)",
        [userId, uploaded[i].url, uploaded[i].publicId, isPrimary, photoStatus],
      );
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    await Promise.all(uploaded.map((p) => deleteCloudinaryImage(p.publicId).catch(() => {})));
    throw err;
  } finally {
    conn.release();
  }

  const [photos] = await pool.query(
    "SELECT id, url, is_primary, status FROM photos WHERE user_id = ? ORDER BY is_primary DESC, id ASC",
    [userId],
  );
  return photos.map((p) => ({
    id: String(p.id),
    url: p.url,
    isPrimary: Boolean(p.is_primary),
    status: p.status,
  }));
}

// Deletes a member photo from both DB and Cloudinary, promoting another photo if needed.
export async function deleteMemberPhoto(userId, photoId) {
  const [[photo]] = await pool.query(
    "SELECT id, public_id, is_primary FROM photos WHERE id = ? AND user_id = ? LIMIT 1",
    [photoId, userId],
  );
  if (!photo) {
    const err = new Error("Photo not found.");
    err.statusCode = 404;
    throw err;
  }

  await pool.query("DELETE FROM photos WHERE id = ? AND user_id = ?", [photoId, userId]);
  if (photo.public_id) {
    await deleteCloudinaryImage(photo.public_id).catch(() => {});
  }

  if (photo.is_primary) {
    const [[nextPhoto]] = await pool.query(
      "SELECT id FROM photos WHERE user_id = ? ORDER BY id ASC LIMIT 1",
      [userId],
    );
    if (nextPhoto) {
      await pool.query("UPDATE photos SET is_primary = TRUE WHERE id = ?", [nextPhoto.id]);
    }
  }
}

// Marks one of the member's photos as their primary profile photo.
export async function setPrimaryPhoto(userId, photoId) {
  const [[photo]] = await pool.query(
    "SELECT id FROM photos WHERE id = ? AND user_id = ? LIMIT 1",
    [photoId, userId],
  );
  if (!photo) {
    const err = new Error("Photo not found.");
    err.statusCode = 404;
    throw err;
  }

  await pool.query("UPDATE photos SET is_primary = FALSE WHERE user_id = ?", [userId]);
  await pool.query("UPDATE photos SET is_primary = TRUE WHERE id = ? AND user_id = ?", [
    photoId,
    userId,
  ]);
}

// Uploads an optional ID document as an authenticated private Cloudinary asset for admin verification.
export async function uploadIdDocument(userId, file, { reviewedBy = null } = {}) {
  if (!file) {
    const err = new Error("Please upload an ID document image.");
    err.statusCode = 400;
    throw err;
  }

  if (!isCloudinaryConfigured()) {
    const err = new Error("Document storage (Cloudinary) is not configured yet.");
    err.statusCode = 503;
    throw err;
  }

  const cleaned = await processImageBuffer(file.buffer, 1600);
  if (!cleaned) {
    const err = new Error("Uploaded file is not a valid image.");
    err.statusCode = 400;
    throw err;
  }

  const { publicId } = await uploadPrivateDocument(cleaned, "sammatham/id-documents");
  if (reviewedBy) {
    await pool.query(
      "INSERT INTO id_documents (user_id, storage_key, status, reviewed_by, reviewed_at) VALUES (?, ?, 'approved', ?, NOW())",
      [userId, publicId, reviewedBy],
    );
    return { status: "approved", message: "ID document uploaded and approved by staff." };
  }

  await pool.query(
    "INSERT INTO id_documents (user_id, storage_key, status) VALUES (?, ?, 'pending')",
    [userId, publicId],
  );

  return { status: "pending", message: "ID document uploaded for admin verification." };
}

// Uploads or replaces a member's horoscope image/chart on Cloudinary and saves the URL on profiles.
export async function uploadHoroscopeDocument(userId, file) {
  if (!file) {
    const err = new Error("Please upload a horoscope image.");
    err.statusCode = 400;
    throw err;
  }

  if (!isCloudinaryConfigured()) {
    const err = new Error("Document storage (Cloudinary) is not configured yet.");
    err.statusCode = 503;
    throw err;
  }

  const cleaned = await processImageBuffer(file.buffer, 1600);
  if (!cleaned) {
    const err = new Error("Uploaded file is not a valid image.");
    err.statusCode = 400;
    throw err;
  }

  const [[existing]] = await pool.query(
    "SELECT horoscope_public_id FROM profiles WHERE user_id = ? LIMIT 1",
    [userId],
  );

  const uploaded = await uploadMemberPhoto(cleaned, "sammatham/horoscopes");

  await pool.query(
    `INSERT INTO profiles (user_id, horoscope_url, horoscope_public_id)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE
       horoscope_url = VALUES(horoscope_url),
       horoscope_public_id = VALUES(horoscope_public_id)`,
    [userId, uploaded.url, uploaded.publicId],
  );

  if (existing?.horoscope_public_id) {
    await deleteCloudinaryImage(existing.horoscope_public_id).catch(() => {});
  }

  return { horoscopeUrl: uploaded.url };
}
