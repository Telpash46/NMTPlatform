process.env.PASSWORD_VAULT_KEY = "test-vault-key";
const test = require("node:test");
const assert = require("node:assert");
const { hashPassword, verifyPassword, isPasswordHash, needsRehash } = require("../helpers/passwords");
const User = require("../models/User");
const vault = require("../helpers/passwordVault");

test("хеш перевіряється правильним паролем і не приймає хибний", async () => {
  for (const pw of ["abc12345", "Пароль-1", "a b c", "x$y$z"]) {
    const h = await hashPassword(pw);
    assert.ok(isPasswordHash(h));
    assert.ok(!h.includes(pw));
    assert.ok(await verifyPassword(pw, h));
    assert.ok(!(await verifyPassword(pw + "1", h)));
  }
});

test("хеші одного пароля різні (сіль)", async () => {
  assert.notStrictEqual(await hashPassword("same"), await hashPassword("same"));
});

test("хук збереження User хешує відкритий пароль і не хешує повторно", async () => {
  const hook = User.schema.s.hooks._pres.get("save").find((h) => h.fn.name === "hashUserPassword").fn;
  const doc = { password: "plain1234", isModified: () => true };
  await hook.call(doc);
  assert.ok(isPasswordHash(doc.password));
  assert.ok(await verifyPassword("plain1234", doc.password));
  const before = doc.password;
  await hook.call(doc);
  assert.strictEqual(doc.password, before);
});

test("новий хеш має параметри OWASP (N=2^14, r=8, p=5)", async () => {
  const h = await hashPassword("x1y2z3w4");
  const [, n, r, p] = h.split("$");
  assert.deepStrictEqual([n, r, p], ["16384", "8", "5"]);
  assert.ok(!needsRehash(h));
});

test("старий хеш (p=1) і відкритий пароль підлягають перехешуванню, але ще перевіряються", async () => {
  const crypto = require("crypto");
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync("oldpass1", salt, 64, { N: 16384, r: 8, p: 1 });
  const old = `scrypt$16384$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
  assert.ok(await verifyPassword("oldpass1", old));
  assert.ok(needsRehash(old));
  assert.ok(needsRehash("plain"));
});

test("JSON користувача не містить пароля", () => {
  const u = new User({ name: "A", surname: "B", class: "11", login: "x", password: "secret" });
  assert.strictEqual(u.toJSON().password, undefined);
});

test("копія пароля для адмінки шифрується й розшифровується; хибний шифртекст дає порожньо", async () => {
  await vault.ready();
  const enc = await vault.encryptPassword("Пароль-123");
  assert.ok(!enc.includes("Пароль-123"));
  assert.strictEqual(vault.decryptPassword(enc), "Пароль-123");
  assert.strictEqual(vault.decryptPassword(enc.slice(0, -2) + "xx"), "");
  assert.strictEqual(vault.decryptPassword(""), "");
});

test("хук User зберігає шифровану копію разом із хешем", async () => {
  await vault.ready();
  const hook = User.schema.s.hooks._pres.get("save").find((h) => h.fn.name === "hashUserPassword").fn;
  const doc = { password: "plain1234", isModified: () => true };
  await hook.call(doc);
  assert.ok(isPasswordHash(doc.password));
  assert.strictEqual(vault.decryptPassword(doc.passwordEnc), "plain1234");
});
