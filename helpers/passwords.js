const crypto = require("crypto");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);
const KEY_LENGTH = 64;
const COST = 16384;
const BLOCK_SIZE = 8;
const PARALLELIZATION = 1;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(String(password), salt, KEY_LENGTH, {
    N: COST,
    r: BLOCK_SIZE,
    p: PARALLELIZATION,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${COST}$${BLOCK_SIZE}$${PARALLELIZATION}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

function isPasswordHash(value) {
  return typeof value === "string" && /^scrypt\$\d+\$\d+\$\d+\$[\w-]+\$[\w-]+$/.test(value);
}

async function verifyPassword(password, stored) {
  if (typeof stored !== "string" || !stored) return false;
  if (!isPasswordHash(stored)) return stored === String(password);

  const [, n, r, p, saltText, hashText] = stored.split("$");
  const expected = Buffer.from(hashText, "base64url");
  const salt = Buffer.from(saltText, "base64url");
  if (!expected.length || !salt.length) return false;
  const actual = await scrypt(String(password), salt, expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
  });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = { hashPassword, isPasswordHash, verifyPassword };
