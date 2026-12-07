/**
 * Ролі адміністраторів, права доступу та серверна сесія адмінки.
 *
 * Сесія — підписаний (HMAC) httpOnly-cookie з id облікового запису. Роль щоразу береться з БД,
 * тому зміна ролі або видалення адміністратора діє одразу, без повторного входу.
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const User = require("../models/User");
const AppSecret = require("../models/AppSecret");

/** Захищений обліковий запис: інші адміністратори не можуть його змінити чи видалити. */
const OWNER_EMAIL = String(process.env.OWNER_EMAIL || "pash7750@gmail.com").trim().toLowerCase();

/**
 * Вбудований службовий вхід (login "admin"), не має запису в БД. Працює лише тоді, коли пароль задано
 * змінною середовища BUILTIN_ADMIN_PASSWORD (щонайменше 8 символів); без неї такого входу немає.
 */
const BUILTIN_ADMIN_ID = "admin";
const BUILTIN_ADMIN_PASSWORD = String(process.env.BUILTIN_ADMIN_PASSWORD || "");

function builtinAdminEnabled() {
  return BUILTIN_ADMIN_PASSWORD.length >= 8;
}

function checkBuiltinAdminPassword(password) {
  if (!builtinAdminEnabled()) return false;
  const digest = (v) => crypto.createHash("sha256").update(String(v)).digest();
  try {
    return crypto.timingSafeEqual(digest(password), digest(BUILTIN_ADMIN_PASSWORD));
  } catch (_) {
    return false;
  }
}

const PERMISSIONS = {
  exam: "Доступ учнів: відкриття та закриття тестування, перегляд варіанта й кодів етапів",
  "exam.config": "Доступ учнів: зміна варіанта та кодів етапів, розбір помилок",
  "sessions.view": "Активні сесії: перегляд",
  sessions: "Активні сесії: завершення, таймер",
  students: "Учні: імпорт, облікові записи, картки",
  "results.view": "Результати: перегляд та експорт",
  "results.grade": "Результати: ручна перевірка відповідей",
  "results.manage": "Результати: видалення, масове зарахування, перерахунок",
  computers: "Комп'ютери та групи",
  tests: "Створення тестів",
  periods: "Навчальні роки та сесії",
  admins: "Адміністратори та їхні ролі",
};
const ALL_PERMISSIONS = Object.keys(PERMISSIONS);

/** Порядок = порядок у списках інтерфейсу. */
const ROLES = {
  admin: {
    label: "Адміністратор",
    description: "Усі розділи панелі, зокрема керування адміністраторами та їхніми ролями.",
    permissions: ALL_PERMISSIONS,
  },
  instructor: {
    label: "Інструктор",
    description: "Відкриття та закриття тестування (варіант і коди — лише перегляд), активні сесії (перегляд, пауза, завершення, таймер), комп'ютери та групи.",
    permissions: ["exam", "sessions.view", "sessions", "computers"],
  },
  teacher: {
    label: "Учитель",
    description: "Перегляд активних сесій і створення тестів.",
    permissions: ["sessions.view", "tests"],
  },
};
const STAFF_ROLES = Object.keys(ROLES);

function normalizeRole(role) {
  return String(role || "").trim().toLowerCase();
}

function isStaffRole(role) {
  return Object.prototype.hasOwnProperty.call(ROLES, normalizeRole(role));
}

function isOwnerLogin(login) {
  return !!OWNER_EMAIL && String(login || "").trim().toLowerCase() === OWNER_EMAIL;
}

function permissionsFor(role) {
  const r = ROLES[normalizeRole(role)];
  return r ? r.permissions.slice() : [];
}

function rolesCatalog() {
  return STAFF_ROLES.map((id) => ({
    id,
    label: ROLES[id].label,
    description: ROLES[id].description,
    permissions: ROLES[id].permissions.slice(),
  }));
}

// ===== Підписаний cookie =====
const COOKIE_NAME = "nmt_admin";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let secretPromise = null;
function getSecret() {
  const fromEnv = String(process.env.ADMIN_SESSION_SECRET || "").trim();
  if (fromEnv) return Promise.resolve(fromEnv);
  if (!secretPromise) {
    secretPromise = AppSecret.findOneAndUpdate(
      { _id: "adminSession" },
      { $setOnInsert: { value: crypto.randomBytes(48).toString("base64url") } },
      { upsert: true, returnDocument: "after" }
    )
      .lean()
      .then((doc) => doc.value);
    secretPromise.catch(() => {
      secretPromise = null;
    });
  }
  return secretPromise;
}

function sign(body, secret) {
  return crypto.createHmac("sha256", secret).update(body).digest("base64url");
}

/** Підписаний токен із довільними полями та строком дії. */
async function signToken(payload, ttlMs) {
  const body = Buffer.from(JSON.stringify({ ...payload, e: Date.now() + ttlMs })).toString("base64url");
  return `${body}.${sign(body, await getSecret())}`;
}

/** Вміст токена, якщо підпис правильний і строк не минув; інакше null. */
async function verifyToken(token) {
  const [body, mac] = String(token || "").split(".");
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(body, await getSecret()));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!data || typeof data !== "object" || !(Number(data.e) > Date.now())) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function createToken(userId) {
  return signToken({ u: String(userId) }, SESSION_TTL_MS);
}

/** Cookie адмінки: лише токени з полем u (токен розбору учня має інше поле й сюди не підійде). */
async function readToken(token) {
  const data = await verifyToken(token);
  return data && data.u ? String(data.u) : null;
}

function readCookie(req, name) {
  const header = String(req.headers.cookie || "");
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}

function cookieAttrs(req) {
  const https = req.secure || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
  return `Path=/; HttpOnly; SameSite=Lax${https ? "; Secure" : ""}`;
}

async function setAuthCookie(req, res, userId) {
  const token = await createToken(userId);
  res.append("Set-Cookie", `${COOKIE_NAME}=${token}; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; ${cookieAttrs(req)}`);
}

function clearAuthCookie(req, res) {
  res.append("Set-Cookie", `${COOKIE_NAME}=; Max-Age=0; ${cookieAttrs(req)}`);
}

// ===== Поточний адміністратор =====
function staffFrom({ id, login, name, role }) {
  const r = normalizeRole(role);
  return { id: String(id), login, name: name || "", role: r, permissions: permissionsFor(r) };
}

/** Короткий кеш, щоб опитування адмінки не ходило в БД за роллю на кожен запит. */
const STAFF_CACHE_MS = 5000;
const staffCache = new Map();

function forgetStaff(id) {
  if (id) staffCache.delete(String(id));
  else staffCache.clear();
}

async function loadStaff(userId) {
  if (userId === BUILTIN_ADMIN_ID) {
    if (!builtinAdminEnabled()) return null; // вхід вимкнено — старі cookie теж не діють
    return staffFrom({ id: BUILTIN_ADMIN_ID, login: "admin", name: "Адміністратор", role: "admin" });
  }
  if (!mongoose.isValidObjectId(userId)) return null;
  const hit = staffCache.get(userId);
  if (hit && hit.until > Date.now()) return hit.staff;
  const user = await User.findOne({ _id: userId, isActive: { $ne: false } }).select("login name role").lean();
  const staff = user && isStaffRole(user.role) ? staffFrom({ id: user._id, ...user }) : null;
  staffCache.set(userId, { staff, until: Date.now() + STAFF_CACHE_MS });
  return staff;
}

/** Обліковий запис адмінки за cookie запиту або null. */
async function staffFromRequest(req) {
  const userId = await readToken(readCookie(req, COOKIE_NAME));
  return userId ? loadStaff(userId) : null;
}

/** Усі /admin/* запити: лише для тих, хто увійшов як адміністратор. Кладе обліковий запис у req.staff. */
async function requireStaff(req, res, next) {
  try {
    const staff = await staffFromRequest(req);
    if (!staff) {
      return res.status(401).json({ success: false, code: "auth", message: "Увійдіть до адмін-панелі знову" });
    }
    req.staff = staff;
    next();
  } catch (err) {
    console.error("[requireStaff]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
}

/** Пускає, якщо роль має хоча б одне з перелічених прав. */
function can(...perms) {
  return (req, res, next) => {
    const have = (req.staff && req.staff.permissions) || [];
    if (perms.some((p) => have.includes(p))) return next();
    res.status(403).json({ success: false, code: "forbidden", message: "Ваша роль не має доступу до цієї дії" });
  };
}

function hasPermission(req, perm) {
  return !!(req.staff && req.staff.permissions.includes(perm));
}

/** Те, що віддаємо браузеру про поточного адміністратора. */
function staffForClient(staff) {
  return {
    role: staff.role,
    roleLabel: ROLES[staff.role].label,
    permissions: staff.permissions,
    assignableRoles: staff.permissions.includes("admins") ? STAFF_ROLES.slice() : [],
  };
}

/**
 * Захищений обліковий запис (OWNER_EMAIL) завжди має існувати з роллю admin.
 * Якщо запису немає — створюється з випадковим паролем (вхід — через Google або після зміни пароля).
 */
async function ensureOwner() {
  if (!OWNER_EMAIL) return;
  const existing = await User.findOne({ login: OWNER_EMAIL });
  if (existing) {
    if (normalizeRole(existing.role) === "admin" && existing.isActive !== false) return;
    existing.role = "admin";
    existing.isActive = true;
    await existing.save();
    forgetStaff(existing._id);
    console.log(`[roles] ${OWNER_EMAIL} — роль адміністратора відновлено.`);
    return;
  }
  const password = crypto.randomBytes(9).toString("base64url");
  await User.create({ name: "Адміністратор", login: OWNER_EMAIL, password, role: "admin", isActive: true });
  console.log(
    `[roles] Створено адміністратора ${OWNER_EMAIL}. Тимчасовий пароль: ${password} (змініть його в розділі «Адміністратори»).`
  );
}

module.exports = {
  OWNER_EMAIL,
  isOwnerLogin,
  staffFrom,
  BUILTIN_ADMIN_ID,
  PERMISSIONS,
  ROLES,
  STAFF_ROLES,
  normalizeRole,
  isStaffRole,
  rolesCatalog,
  setAuthCookie,
  clearAuthCookie,
  requireStaff,
  signToken,
  verifyToken,
  readCookie,
  cookieAttrs,
  staffFromRequest,
  checkBuiltinAdminPassword,
  can,
  hasPermission,
  staffForClient,
  forgetStaff,
  ensureOwner,
};
