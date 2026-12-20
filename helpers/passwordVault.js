/**
 * Зашифрована копія пароля учня — лише для показу адміністратору в адмінці та друку карток.
 * Вхід перевіряється ТІЛЬКИ за хешем (helpers/passwords.js); копія на вхід не впливає.
 *
 * AES-256-GCM, ключ — змінна PASSWORD_VAULT_KEY. Якщо її не задано, ключ генерується й зберігається
 * в MongoDB (AppSecret): це захищає лише від випадкового перегляду, але не від того, хто має доступ до бази.
 * Для реального захисту задайте PASSWORD_VAULT_KEY у змінних середовища (ключ тоді не лежить поруч із даними).
 */
const crypto = require("crypto");
const AppSecret = require("../models/AppSecret");

let keyPromise = null;
let keyCache = null;

function loadKey() {
  if (keyPromise) return keyPromise;
  const fromEnv = String(process.env.PASSWORD_VAULT_KEY || "").trim();
  keyPromise = (fromEnv
    ? Promise.resolve(fromEnv)
    : AppSecret.findOneAndUpdate(
        { _id: "passwordVault" },
        { $setOnInsert: { value: crypto.randomBytes(48).toString("base64url") } },
        { upsert: true, returnDocument: "after" }
      )
        .lean()
        .then((d) => d.value)
  ).then((raw) => {
    keyCache = crypto.createHash("sha256").update(String(raw)).digest();
    return keyCache;
  });
  keyPromise.catch(() => {
    keyPromise = null;
  });
  return keyPromise;
}

/** Викликати (await) перед синхронним decryptPassword. */
async function ready() {
  await loadKey();
}

async function encryptPassword(plain) {
  const key = await loadKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${data.toString("base64url")}`;
}

/** Розшифрований пароль або "" (немає копії, зіпсована копія, чужий ключ). Потребує попереднього ready(). */
function decryptPassword(stored) {
  if (!stored || !keyCache) return "";
  try {
    const [ver, iv, tag, data] = String(stored).split(".");
    if (ver !== "v1") return "";
    const d = crypto.createDecipheriv("aes-256-gcm", keyCache, Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
  } catch (_) {
    return "";
  }
}

module.exports = { ready, encryptPassword, decryptPassword };
