process.env.ADMIN_SESSION_SECRET = "test-secret";
const test = require("node:test");
const assert = require("node:assert");
const adminAuth = require("../helpers/adminAuth");
const studentAuth = require("../helpers/studentAuth");

const OWNER = "64b000000000000000000001";
const OTHER = "64b000000000000000000002";
const SID = "64b0000000000000000000aa";

async function cookieFor(payload) {
  const token = await adminAuth.signToken(payload, 60_000);
  return `${studentAuth.COOKIE_NAME}=${token}`;
}

function run(mw, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(b) { resolve({ status: this.statusCode, body: b, next: false }); },
    };
    Promise.resolve(mw({ headers: {}, body: {}, params: {}, query: {}, ...req }, res, () => resolve({ status: 200, next: true })));
  });
}

const sessions = {
  [SID]: { userId: OWNER, isFinished: false, status: "active" },
};
const loadSession = async (id) => sessions[id] || null;

test("без cookie учня — 401", async () => {
  const r = await run(studentAuth.requireSessionOwner({ loadSession }), { body: { sessionId: SID } });
  assert.strictEqual(r.status, 401);
});

test("чужий cookie — 403, власний — пропускає", async () => {
  const mw = studentAuth.requireSessionOwner({ loadSession });
  const other = await run(mw, { headers: { cookie: await cookieFor({ s: OTHER }) }, body: { sessionId: SID } });
  assert.strictEqual(other.status, 403);
  const own = await run(mw, { headers: { cookie: await cookieFor({ s: OWNER }) }, body: { sessionId: SID } });
  assert.strictEqual(own.next, true);
});

test("sessionId береться з params і query", async () => {
  const mw = studentAuth.requireSessionOwner({ loadSession });
  const headers = { cookie: await cookieFor({ s: OWNER }) };
  assert.strictEqual((await run(mw, { headers, params: { id: SID } })).next, true);
  assert.strictEqual((await run(mw, { headers, query: { sessionId: SID } })).next, true);
  assert.strictEqual((await run(mw, { headers, params: { sessionId: SID } })).next, true);
});

test("неіснуюча або некоректна сесія — 404", async () => {
  const mw = studentAuth.requireSessionOwner({ loadSession });
  const headers = { cookie: await cookieFor({ s: OWNER }) };
  assert.strictEqual((await run(mw, { headers, body: { sessionId: "nope" } })).status, 404);
  assert.strictEqual((await run(mw, { headers, body: { sessionId: "64b0000000000000000000bb" } })).status, 404);
});

test("результат віддається лише завершеній сесії власника", async () => {
  const mw = studentAuth.requireSessionOwner({ loadSession, requireFinished: true });
  const headers = { cookie: await cookieFor({ s: OWNER }) };
  const active = await run(mw, { headers, params: { sessionId: SID } });
  assert.strictEqual(active.status, 403);
  sessions[SID] = { userId: OWNER, isFinished: true, status: "finished" };
  assert.strictEqual((await run(mw, { headers, params: { sessionId: SID } })).next, true);
  const stranger = await run(mw, { headers: { cookie: await cookieFor({ s: OTHER }) }, params: { sessionId: SID } });
  assert.strictEqual(stranger.status, 403);
});

test("токени адмінки та розбору не підходять як cookie учня", async () => {
  const mw = studentAuth.requireSessionOwner({ loadSession });
  for (const payload of [{ u: OWNER }, { r: OWNER }]) {
    const r = await run(mw, { headers: { cookie: await cookieFor(payload) }, body: { sessionId: SID } });
    assert.strictEqual(r.status, 401);
  }
});

test("підроблений підпис відхиляється", async () => {
  const good = (await cookieFor({ s: OWNER })).replace(/.$/, (c) => (c === "A" ? "B" : "A"));
  const r = await run(studentAuth.requireSessionOwner({ loadSession }), { headers: { cookie: good }, body: { sessionId: SID } });
  assert.strictEqual(r.status, 401);
});

test("requireSelf: userId у тілі має збігатися з cookie", async () => {
  const headers = { cookie: await cookieFor({ s: OWNER }) };
  assert.strictEqual((await run(studentAuth.requireSelf, { headers, body: { userId: OWNER } })).next, true);
  assert.strictEqual((await run(studentAuth.requireSelf, { headers, body: { userId: OTHER } })).status, 403);
  assert.strictEqual((await run(studentAuth.requireSelf, { body: { userId: OWNER } })).status, 401);
});
