// Phone number masking helper for admin views.

// Masks a phone number so only the first 2 and last 4 digits are visible (e.g. 98****3210).
export function maskPhone(phone) {
  const digits = String(phone || "").trim();
  if (!digits) return "";
  if (digits.length <= 6) {
    return "*".repeat(digits.length);
  }
  const head = digits.slice(0, 2);
  const tail = digits.slice(-4);
  const middle = "*".repeat(digits.length - 6);
  return `${head}${middle}${tail}`;
}
