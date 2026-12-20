#!/usr/bin/env node
/**
 * Скрипт приймання завдання «паролі користувачів зберігаються відкритим текстом».
 * Однаково перевіряє будь-яку гілку/реалізацію (scrypt, bcrypt, argon2…): він лише запускає сервер
 * і дивиться на HTTP-відповіді та на документи в MongoDB, не знаючи алгоритму хешування.
 *
 * Запуск (БАЗА МАЄ БУТИ ТЕСТОВОЮ — скрипт створює й змінює облікові записи):
 *   node scripts/acceptance_passwords.js --repo <шлях до checkout гілки> --mongo <MONGODB_URI тестової БД>
 * Необов'язково: --port 3999, --json report.json
 *
 * Результат: 12 перевірок «так/ні», підсумок «пройдено N з 12», код виходу 0 лише якщо пройдено всі.
 */
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { createRequire } = require("module");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const REPO = path.resolve(arg("repo", "."));
const MONGO = arg("mongo", process.env.ACCEPTANCE_MONGODB_URI || "");
const PORT = Number(arg("port", "3999"));
const REPORT = arg("json", "");
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_PASSWORD = "Accept-Admin-9f3k2";
const PW = { student: "Pw-Student-4821", changed: "Pw-Changed-7730", imported: "Pw-Import-1156" };

if (!MONGO) {
  console.error("Вкажіть тестову базу: --mongo <uri> (або ACCEPTANCE_MONGODB_URI)");
  process.exit(2);
}
if (!fs.existsSync(path.join(REPO, "server.js"))) {
  console.error(`У ${REPO} немає server.js`);
  process.exit(2);
}

const results = [];
function check(id, title, ok, detail = "") {
  results.push({ id, title, ok: !!ok, detail });
  console.log(`${ok ? "ТАК " : "НІ   "} ${String(id).padStart(2)}. ${title}${detail ? "  — " + detail : ""}`);
}

// ---- HTTP з cookie ----
class Client {
  constructor() { this.cookies = new Map(); }
  async req(method, url, body) {
    const res = await fetch(BASE + url, {
      method,
      headers: {
        "content-type": "application/json",
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
      if (/Max-Age=0/i.test(c) || value === "") this.cookies.delete(name); else this.cookies.set(name, value);
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* не JSON */ }
    return { status: res.status, text, json };
  }
}

// ---- Сервер ----
let server = null;
function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, ["server.js"], {
      cwd: REPO,
      env: {
        ...process.env,
        PORT: String(PORT),
        MONGODB_URI: MONGO,
        NODE_ENV: "production",
        SSL_ENABLED: "false",
        BUILTIN_ADMIN_PASSWORD: ADMIN_PASSWORD,
        ADMIN_SESSION_SECRET: "acceptance-secret",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    const onData = (d) => { log += d; if (/server started on port/i.test(log)) resolve(); };
    server.stdout.on("data", onData);
    server.stderr.on("data", onData);
    server.on("exit", (code) => reject(new Error(`сервер завершився (код ${code}):\n${log.slice(-800)}`)));
    setTimeout(() => reject(new Error("сервер не стартував за 40 с:\n" + log.slice(-800))), 40000);
  });
}
function stopServer() {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.removeAllListeners("exit");
    server.once("exit", resolve);
    server.kill();
    setTimeout(resolve, 3000);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Основний сценарій ----
async function main() {
  const repoRequire = createRequire(path.join(REPO, "package.json"));
  const { MongoClient } = repoRequire("mongodb");
  const mongo = new MongoClient(MONGO);
  await mongo.connect();
  const db = mongo.db();
  const users = db.collection("users");
  await users.deleteMany({ login: /^acc_/ });

  // Записуємо «застарілий» відкритий пароль напряму в БД — імітація бази зі старих часів.
  await users.insertOne({
    name: "Legacy", surname: "Plain", class: "11", login: "acc_legacy", password: "Legacy-Plain-1", role: "student",
    isActive: true, electiveSubject: "history", createdAt: new Date(), updatedAt: new Date(),
  });

  await startServer();
  await sleep(4000); // фонова міграція/сід після старту

  const admin = new Client();
  const loginAdmin = await admin.req("POST", "/login", { username: "admin", password: ADMIN_PASSWORD });
  if (!loginAdmin.json?.success) throw new Error("не вдалося увійти як адміністратор: " + loginAdmin.text.slice(0, 200));
  await admin.req("POST", "/admin/exam-settings", { open: true });

  // Створення учня через адмінку
  const created = await admin.req("POST", "/admin/students", {
    fullName: "Тестовий Учень", className: "11-А", electiveSubject: "history", login: "acc_student", password: PW.student,
  });
  // Імпорт
  const imported = await admin.req("POST", "/admin/students/import", {
    students: [{ fullName: "Імпортований Учень", className: "11-Б", electiveSubject: "history", login: "acc_import", password: PW.imported }],
  });

  const doc = async (login) => users.findOne({ login });
  const allPlainValues = [PW.student, PW.changed, PW.imported, "Legacy-Plain-1", ADMIN_PASSWORD];

  // 1. У БД немає відкритого тексту після старту (зокрема й «застарілого» запису)
  const legacy = await doc("acc_legacy");
  const stu = await doc("acc_student");
  const imp = await doc("acc_import");
  const stored = [legacy, stu, imp].map((u) => String(u?.password ?? ""));
  check(1, "У БД немає відкритого тексту після старту (старий запис змігровано)", stored.every((p) => p && !allPlainValues.includes(p)),
    legacy && legacy.password === "Legacy-Plain-1" ? "старий запис лишився відкритим" : "");

  // 2. Збережене значення не містить пароля у жодному вигляді
  check(2, "Збережене значення не містить самого пароля", stored.every((p, i) => !p.includes([ "Legacy-Plain-1", PW.student, PW.imported ][i])));

  // 3. Відповіді адмінки не містять поля password / хеша
  const list = await admin.req("GET", "/admin/students");
  const listText = list.text + (created.text || "") + (imported.text || "");
  check(3, "Відповіді адмінки про учнів не містять пароля чи хеша",
    !/"password"\s*:/i.test(listText) && !stored.some((p) => p && listText.includes(p)));

  // 4. Відповідь входу не містить пароля чи хеша
  const stuClient = new Client();
  const okLogin = await stuClient.req("POST", "/login", { username: "acc_student", password: PW.student });
  check(4, "Відповідь входу не містить пароля чи хеша", okLogin.json?.success === true && !/"password"\s*:/i.test(okLogin.text) && !stored.some((p) => p && okLogin.text.includes(p)));

  // 5-6. Вхід з правильним і неправильним паролем
  check(5, "Вхід із правильним паролем успішний", okLogin.json?.success === true && okLogin.status === 200);
  const bad = await new Client().req("POST", "/login", { username: "acc_student", password: PW.student + "x" });
  check(6, "Вхід із неправильним паролем відхилено", bad.json?.success === false && bad.status >= 400);

  // 7. Старий запис після міграції входить зі старим паролем
  const legacyLogin = await new Client().req("POST", "/login", { username: "acc_legacy", password: "Legacy-Plain-1" });
  check(7, "Змігрований старий запис входить зі своїм паролем", legacyLogin.json?.success === true);

  // 8. Перезапуск (повторний сід users.json) не відновлює відкритий текст
  await stopServer();
  await startServer();
  await sleep(4000);
  const after = (await users.find({ login: /^acc_/ }).toArray()).map((u) => String(u.password));
  check(8, "Після перезапуску (сід users.json) відкритого тексту в БД немає", after.every((p) => !allPlainValues.includes(p)));

  // 9. Імпорт зберігає хеш, а не відкритий пароль, і вхід працює
  const impLogin = await new Client().req("POST", "/login", { username: "acc_import", password: PW.imported });
  check(9, "Імпортований учень збережений як хеш і входить", impLogin.json?.success === true && !allPlainValues.includes(String((await doc("acc_import"))?.password)));

  // 10. Редагування без нового пароля не ламає старий
  const admin2 = new Client();
  await admin2.req("POST", "/login", { username: "admin", password: ADMIN_PASSWORD });
  const id = String((await doc("acc_student"))._id);
  const hashBefore = String((await doc("acc_student")).password);
  await admin2.req("POST", `/admin/students/${id}`, { fullName: "Змінений Учень", className: "11-А", electiveSubject: "history", login: "acc_student", password: "" });
  const stillOk = await new Client().req("POST", "/login", { username: "acc_student", password: PW.student });
  check(10, "Редагування без нового пароля залишає старий пароль чинним", stillOk.json?.success === true && String((await doc("acc_student")).password) === hashBefore);

  // 11. Зміна пароля: старий не діє, новий діє
  await admin2.req("POST", `/admin/students/${id}`, { fullName: "Змінений Учень", className: "11-А", electiveSubject: "history", login: "acc_student", password: PW.changed });
  const oldFails = await new Client().req("POST", "/login", { username: "acc_student", password: PW.student });
  const newWorks = await new Client().req("POST", "/login", { username: "acc_student", password: PW.changed });
  check(11, "Після зміни пароля старий не діє, новий діє", oldFails.json?.success === false && newWorks.json?.success === true);

  // 12. Параметри хешування не нижчі за мінімум OWASP; у коді немає вбудованого пароля адміністратора
  const h = String((await doc("acc_student")).password);
  const verdict = owaspVerdict(h);
  const src = scanForBuiltinPassword(REPO);
  check(12, "Параметри хешування ≥ мінімуму OWASP і немає вбудованого пароля адміністратора", verdict.ok && !src.found,
    `${verdict.note}${src.found ? "; пароль у коді: " + src.where : ""}`);

  await users.deleteMany({ login: /^acc_/ });
  await mongo.close();
}

/** Розпізнає формат хеша й порівнює з мінімумами OWASP Password Storage Cheat Sheet. */
function owaspVerdict(h) {
  let m;
  if ((m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$/.exec(h))) {
    const N = +m[1], r = +m[2], p = +m[3];
    const ok = r >= 8 && ((N >= 2 ** 17 && p >= 1) || (N >= 2 ** 16 && p >= 2) || (N >= 2 ** 15 && p >= 3) || (N >= 2 ** 14 && p >= 5) || (N >= 2 ** 13 && p >= 10));
    return { ok, note: `scrypt N=${N}, r=${r}, p=${p}` };
  }
  if ((m = /^\$2[aby]\$(\d+)\$/.exec(h))) return { ok: +m[1] >= 10, note: `bcrypt cost=${m[1]}` };
  if ((m = /^\$argon2(id|i|d)\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(h))) {
    const mem = +m[2], t = +m[3], p = +m[4];
    const ok = m[1] === "id" && p >= 1 && ((mem >= 47104 && t >= 1) || (mem >= 19456 && t >= 2) || (mem >= 12288 && t >= 3) || (mem >= 9216 && t >= 4) || (mem >= 7168 && t >= 5));
    return { ok, note: `argon2${m[1]} m=${mem}, t=${t}, p=${p}` };
  }
  if ((m = /^pbkdf2[-$:_a-z0-9]*?\$(\d+)\$/i.exec(h)) && +m[1] >= 600000) return { ok: true, note: `pbkdf2 ${m[1]}` };
  return { ok: false, note: "невідомий або слабкий формат хеша" };
}

function scanForBuiltinPassword(repo) {
  const files = ["controllers/authController.js", "helpers/adminAuth.js", "server.js", "public/login.js"];
  for (const f of files) {
    const p = path.join(repo, f);
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, "utf8");
    if (/password(Text)?\s*===?\s*["'`][^"'`]{4,}["'`]/.test(text)) return { found: true, where: f };
  }
  return { found: false };
}

main()
  .catch((e) => { console.error("ПОМИЛКА ПРИЙМАННЯ:", e.message); process.exitCode = 2; })
  .finally(async () => {
    await stopServer();
    const passed = results.filter((r) => r.ok).length;
    console.log(`\nПідсумок: пройдено ${passed} з 12`);
    if (REPORT) fs.writeFileSync(REPORT, JSON.stringify({ repo: REPO, passed, total: 12, results }, null, 2));
    if (process.exitCode !== 2) process.exitCode = passed === 12 ? 0 : 1;
    process.exit();
  });
