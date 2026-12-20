#!/usr/bin/env node
/**
 * Навантажувальний тест: N віртуальних учнів одночасно входять, стартують сесію, відповідають на питання
 * та завершують тест. Виводить p50/p95/p99 і частку помилок за кожним кроком.
 *
 * ТІЛЬКИ ДЛЯ ТЕСТОВОГО СЕРЕДОВИЩА: створює облікові записи та сесії.
 *   node scripts/load_test.js --base https://staging.example.com --admin-login admin --admin-password *** \
 *        --students 100 --answers 10 --runs 3 --json load.json
 *
 * Для кожного запуску створюються учні lt_<run>_<n> з відомим паролем; після тесту вони видаляються через адмінку.
 * Результати кількох запусків (--runs) дають медіану й розкид — одного виміру для висновків недостатньо.
 */
const fs = require("fs");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const BASE = String(arg("base", "http://127.0.0.1:3000")).replace(/\/$/, "");
const ADMIN_LOGIN = arg("admin-login", "admin");
const ADMIN_PASSWORD = arg("admin-password", process.env.LOAD_ADMIN_PASSWORD || "");
const STUDENTS = Number(arg("students", "100"));
const ANSWERS = Number(arg("answers", "10"));
const RUNS = Number(arg("runs", "3"));
const PC = arg("computer", "LT");
const OUT = arg("json", "");
const PASSWORD = "Load-Test-4417";

if (!ADMIN_PASSWORD) { console.error("Вкажіть --admin-password (або LOAD_ADMIN_PASSWORD)"); process.exit(2); }
if (/\.(com|ua|org|net|app)\b/.test(BASE) && !/(staging|test|dev|preview|localhost)/i.test(BASE) && !process.argv.includes("--i-know-this-is-not-production")) {
  console.error("Схоже на бойовий хост. Запускайте лише проти тестового середовища (або додайте --i-know-this-is-not-production).");
  process.exit(2);
}

class Client {
  constructor() { this.cookies = new Map(); }
  async req(method, url, body) {
    const t0 = performance.now();
    let status = 0, json = null;
    try {
      const res = await fetch(BASE + url, {
        method,
        headers: { "content-type": "application/json", cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      status = res.status;
      for (const c of res.headers.getSetCookie?.() || []) {
        const [pair] = c.split(";");
        const i = pair.indexOf("=");
        this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
      json = await res.json().catch(() => null);
    } catch (_) { /* мережева помилка → status 0 */ }
    return { status, json, ms: performance.now() - t0 };
  }
}

function pct(sorted, p) {
  if (!sorted.length) return null;
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]);
}
function summarize(samples) {
  const ms = samples.filter((s) => s.ok).map((s) => s.ms).sort((a, b) => a - b);
  return {
    n: samples.length,
    errors: samples.filter((s) => !s.ok).length,
    p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99), max: ms.length ? Math.round(ms[ms.length - 1]) : null,
  };
}

async function oneRun(runNo, admin) {
  const steps = { login: [], start: [], questions: [], answer: [], finish: [], result: [] };
  // видалення в адмінці «м'яке» (логін лишається зайнятим), тому кожен запуск має унікальну мітку
  const tag = Date.now().toString(36);
  const logins = Array.from({ length: STUDENTS }, (_, i) => `lt_${tag}_${runNo}_${i}`);
  for (const login of logins) {
    await admin.req("POST", "/admin/students", {
      fullName: `Load Test ${login}`, className: "LT", electiveSubject: "history", login, password: PASSWORD,
    });
  }
  const t0 = performance.now();
  await Promise.all(logins.map(async (login) => {
    const c = new Client();
    const rec = (name, r, okFn = (x) => x.status === 200 && x.json?.success !== false) => steps[name].push({ ms: r.ms, ok: okFn(r) });

    const l = await c.req("POST", "/login", { username: login, password: PASSWORD, computerNumber: PC });
    rec("login", l);
    if (!l.json?.success) return;
    const s = await c.req("POST", "/start-session", { userId: l.json.user.id, electiveSubject: "history", variant: l.json.user.variant });
    rec("start", s);
    const sessionId = s.json?.session?.id || s.json?.session?._id;
    if (!sessionId) return;
    const q = await c.req("GET", `/questions?sessionId=${sessionId}`);
    rec("questions", q);
    const list = Array.isArray(q.json?.questions) ? q.json.questions : Array.isArray(q.json) ? q.json : [];
    for (const item of list.slice(0, ANSWERS)) {
      rec("answer", await c.req("POST", "/save-answer", { sessionId, questionId: item.id, answer: "А" }));
    }
    rec("finish", await c.req("POST", "/finish-session", { sessionId }));
    rec("result", await c.req("GET", `/result/${sessionId}`));
  }));
  const wall = Math.round(performance.now() - t0);
  // прибирання
  const list = await admin.req("GET", "/admin/students");
  const ids = (list.json?.students || list.json?.rows || []).filter((s) => /^lt_/.test(s.login)).map((s) => s.id);
  if (ids.length) await admin.req("POST", "/admin/students/bulk-delete", { ids });
  return { run: runNo, wallMs: wall, steps: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, summarize(v)])) };
}

(async () => {
  const admin = new Client();
  const a = await admin.req("POST", "/login", { username: ADMIN_LOGIN, password: ADMIN_PASSWORD });
  if (!a.json?.success) { console.error("Не вдалося увійти як адміністратор"); process.exit(2); }
  await admin.req("POST", "/admin/exam-settings", { open: true });

  const runs = [];
  for (let r = 1; r <= RUNS; r += 1) {
    const res = await oneRun(r, admin);
    runs.push(res);
    console.log(`\nЗапуск ${r}: ${STUDENTS} учнів, загалом ${res.wallMs} мс`);
    console.table(res.steps);
  }
  const med = (arr) => { const s = [...arr].filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const aggregate = {};
  for (const step of Object.keys(runs[0].steps)) {
    aggregate[step] = {
      p95_median: med(runs.map((r) => r.steps[step].p95)),
      p95_min: Math.min(...runs.map((r) => r.steps[step].p95 ?? Infinity)),
      p95_max: Math.max(...runs.map((r) => r.steps[step].p95 ?? 0)),
      errors_total: runs.reduce((t, r) => t + r.steps[step].errors, 0),
    };
  }
  console.log("\nПідсумок за всіма запусками (p95, мс):");
  console.table(aggregate);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ base: BASE, students: STUDENTS, answers: ANSWERS, runs, aggregate }, null, 2));
})();
