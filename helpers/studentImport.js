const crypto = require("crypto");

/** Розбиття fullName: перше слово — прізвище, решта — ім'я (як у списках). */
function splitFullName(full) {
  const p = String(full || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (p.length === 0) return { surname: "—", name: "" };
  if (p.length === 1) return { surname: p[0], name: "" };
  return { surname: p[0], name: p.slice(1).join(" ") };
}

function generatePassword(length = 10) {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(length);
  let s = "";
  for (let i = 0; i < length; i += 1) {
    s += chars[bytes[i] % chars.length];
  }
  return s;
}

module.exports = {
  splitFullName,
  generatePassword,
};
