/**
 * Захист паролів у базі.
 *
 * - Службові облікові записи (усі ролі, крім student): незворотний хеш scrypt.
 * - Учні: шифрування AES-256-GCM, бо адмінка показує їхні паролі та друкує картки.
 *   Ключ — змінна середовища PASSWORD_ENCRYPTION_KEY (у базі його немає).
 *
 * Значення без префікса — старий пароль відкритим текстом, ще не перетворений міграцією.
 */
const crypto = require("crypto");

const HASH_PREFIX = "scrypt:v1:";
const ENC_PREFIX = "enc:v1:";
const KEY_MIN_LENGTH = 32;

function isStudentRole(role) {
  const r = String(role || "").trim().toLowerCase();
  return r === "" || r === "student";
}

function encryptionKey() {
  const secret = String(process.env.PASSWORD_ENCRYPTION_KEY || "");
  if (secret.length < KEY_MIN_LENGTH) return null;
  return crypto.createHash("sha256").update(secret).digest();
}

function hasEncryptionKey() {
  return encryptionKey() !== null;
}

function hashPassword(plain) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(plain, salt, 32);
  return `${HASH_PREFIX}${salt.toString("base64url")}:${hash.toString("base64url")}`;
}

function encryptPassword(plain) {
  const key = encryptionKey();
  if (!key) {
    throw new Error(`PASSWORD_ENCRYPTION_KEY не задано або коротший за ${KEY_MIN_LENGTH} символи`);
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const parts = [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url"));
  return ENC_PREFIX + parts.join(":");
}

/** Повертає null, якщо ключа немає, він інший або значення пошкоджене. */
function decryptPassword(stored) {
  const key = encryptionKey();
  if (!key) return null;
  try {
    const [iv, tag, data] = stored.slice(ENC_PREFIX.length).split(":").map((p) => Buffer.from(p, "base64url"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch (_) {
    return null;
  }
}

/** Значення для запису в базу. Приймає лише пароль відкритим текстом. */
function protectPassword(plain, role) {
  const text = String(plain ?? "");
  if (!text) return text;
  return isStudentRole(role) ? encryptPassword(text) : hashPassword(text);
}

function safeEqual(a, b) {
  const digest = (v) => crypto.createHash("sha256").update(v).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

/** Чи відповідає введений пароль тому, що збережено в базі. */
function verifyPassword(plain, stored) {
  const text = String(plain ?? "");
  const value = String(stored ?? "");
  if (!text || !value) return false;
  if (value.startsWith(HASH_PREFIX)) {
    const [salt, hash] = value.slice(HASH_PREFIX.length).split(":");
    const expected = Buffer.from(hash || "", "base64url");
    if (expected.length !== 32) return false;
    return crypto.timingSafeEqual(crypto.scryptSync(text, Buffer.from(salt, "base64url"), 32), expected);
  }
  if (value.startsWith(ENC_PREFIX)) {
    const original = decryptPassword(value);
    return original !== null && safeEqual(text, original);
  }
  return safeEqual(text, value);
}

/** Пароль учня для адмінки та карток; "" — якщо його неможливо відновити. */
function revealPassword(stored) {
  const value = String(stored ?? "");
  if (value.startsWith(HASH_PREFIX)) return "";
  if (value.startsWith(ENC_PREFIX)) return decryptPassword(value) ?? "";
  return value;
}

/** Чи треба перетворити збережене значення (відкритий текст або шифр у службового запису). */
function needsProtection(stored, role) {
  const value = String(stored ?? "");
  if (!value || value.startsWith(HASH_PREFIX)) return false;
  if (value.startsWith(ENC_PREFIX)) return !isStudentRole(role);
  return true;
}

module.exports = {
  KEY_MIN_LENGTH,
  hasEncryptionKey,
  protectPassword,
  verifyPassword,
  revealPassword,
  needsProtection,
};
