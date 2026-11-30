import { pool } from "../config/db.js";
import { getOppositeGender } from "../utils/gender.js";
import { isBlockedBetween } from "../utils/memberCard.js";
import { calculatePorutham } from "../utils/porutham.js";
import { sendError, sendSuccess } from "../utils/response.js";

// Handles GET /api/horoscope/match/:memberId — computes 10-Porutham between signed-in user and target member.
export async function getHoroscopeMatch(req, res) {
  const memberId = req.params.memberId;
  if (!/^\d+$/.test(memberId)) {
    return sendError(res, "Invalid member ID.", 400);
  }
  if (String(req.user.id) === memberId) {
    return sendError(res, "Choose another member to check horoscope compatibility.", 400);
  }

  const oppositeGender = getOppositeGender(req.user.gender);

  const [[target]] = await pool.query(
    `SELECT u.id, u.profile_code, u.name, u.gender, u.status, p.star, p.rasi, p.dosham
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.id = ? AND u.role = 'user'
      LIMIT 1`,
    [memberId],
  );

  if (!target || target.status !== "approved" || target.gender !== oppositeGender) {
    return sendError(res, "Member not found.", 404);
  }
  if (await isBlockedBetween(req.user.id, target.id)) {
    return sendError(res, "This profile is not available.", 403);
  }

  const [[selfProfile]] = await pool.query(
    "SELECT star, rasi, dosham FROM profiles WHERE user_id = ? LIMIT 1",
    [req.user.id],
  );

  const bride = req.user.gender === "female"
    ? { star: selfProfile?.star, rasi: selfProfile?.rasi }
    : { star: target.star, rasi: target.rasi };
  const groom = req.user.gender === "male"
    ? { star: selfProfile?.star, rasi: selfProfile?.rasi }
    : { star: target.star, rasi: target.rasi };

  const match = calculatePorutham({
    brideStar: bride.star,
    brideRasi: bride.rasi,
    groomStar: groom.star,
    groomRasi: groom.rasi,
  });

  return sendSuccess(res, {
    memberId: String(target.id),
    memberProfileCode: target.profile_code || "",
    memberName: target.name,
    memberStar: target.star || "",
    memberRasi: target.rasi || "",
    memberDosham: target.dosham || "No dosham",
    selfStar: selfProfile?.star || "",
    selfRasi: selfProfile?.rasi || "",
    selfDosham: selfProfile?.dosham || "No dosham",
    horoscope: match,
  });
}
