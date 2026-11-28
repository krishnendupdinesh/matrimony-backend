// Returns the opposite matrimony gender from a member's DB-stored gender value.
export function getOppositeGender(gender) {
  const normalized = String(gender || "").trim().toLowerCase();
  if (normalized === "male") return "female";
  if (normalized === "female") return "male";

  const err = new Error("Your account gender is not set. Please contact support.");
  err.statusCode = 400;
  throw err;
}
