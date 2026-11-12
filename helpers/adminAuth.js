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

/** Перший суперадміністратор: отримує роль, доки в базі немає жодного суперадміністратора. */
const SUPERADMIN_EMAIL = String(process.env.SUPERADMIN_EMAIL || "pash7750@gmail.com").trim().toLowerCase();

/** Вбудований службовий вхід (login "admin"), не має запису в БД. */
const BUILTIN_ADMIN_ID = "admin";

const PERMISSIONS = {
  exam: "Доступ учнів: відкриття тестування, варіант, коди етапів",
  sessions: "Активні сесії: перегляд, завершення, таймер",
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
  superadmin: {
    label: "Суперадміністратор",
    description: "Повний доступ. Єдиний, хто керує суперадміністраторами та може призначати цю роль.",
    permissions: ALL_PERMISSIONS,
  },
  admin: {
    label: "Адміністратор",
    description: "Усі розділи панелі. Керує адміністраторами та їхніми ролями, крім суперадміністраторів.",
    permissions: ALL_PERMISSIONS,
  },
  organizer: {
    label: "Організатор тестування",
    description: "Проведення тестування: доступ учнів, активні сесії, таймер, учні, комп'ютери, перегляд результатів.",
    permissions: ["exam", "sessions", "students", "computers", "results.view"],
  },
  reviewer: {
    label: "Перевіряючий",
    description: "Перегляд та експорт результатів, ручна перевірка відповідей.",
    permissions: ["results.view", "results.grade"],
  },
  editor: {
    label: "Редактор тестів",
    description: "Лише розділ «Створення тестів»: варіанти та питання.",
    permissions: ["tests"],
  },
};
const STAFF_ROLES = Object.keys(ROLES);

function normalizeRole(role) {
  return String(role || "").trim().toLowerCase();
}

function isStaffRole(role) {
  return Object.prototype.hasOwnProperty.call(ROLES, normalizeRole(role));
}

function permissionsForRole(role) {
  const r = ROLES[normalizeRole(role)];
  return r ? r.permissions.slice() : [];
}

/** Ролі, які `actorRole` може призначати іншим. */
function assignableRoles(actorRole) {
  const actor = normalizeRole(actorRole);
  if (!permissionsForRole(actor).includes("admins")) return [];
  return actor === "superadmin" ? STAFF_ROLES.slice() : STAFF_ROLES.filter((r) => r !== "superadmin");
}

/** Чи може `actorRole` змінювати/видаляти обліковий запис із роллю `targetRole`. */
function canManageRole(actorRole, targetRole) {
  return assignableRoles(actorRole).includes(normalizeRole(targetRole));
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

async function createToken(userId) {
  const body = Buffer.from(JSON.stringify({ u: String(userId), e: Date.now() + SESSION_TTL_MS })).toString("base64url");
  return `${body}.${sign(body, await getSecret())}`;
}

async function readToken(token) {
  const [body, mac] = String(token || "").split(".");
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(body, await getSecret()));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!data || !data.u || !(Number(data.e) > Date.now())) return null;
    return String(data.u);
  } catch (_) {
    return null;
  }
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
  return { id: String(id), login, name: name || "", role: r, permissions: permissionsForRole(r) };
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

/** Усі /admin/* запити: лише для тих, хто увійшов як адміністратор. Кладе обліковий запис у req.staff. */
async function requireStaff(req, res, next) {
  try {
    const userId = await readToken(readCookie(req, COOKIE_NAME));
    const staff = userId ? await loadStaff(userId) : null;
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
    assignableRoles: assignableRoles(staff.role),
  };
}

/**
 * Якщо в базі немає жодного суперадміністратора — роль отримує SUPERADMIN_EMAIL.
 * Обліковий запис створюється, якщо його ще немає (пароль випадковий, вхід — через Google або після зміни пароля).
 */
async function ensureSuperAdmin() {
  if (!SUPERADMIN_EMAIL) return;
  if (await User.exists({ role: "superadmin", isActive: { $ne: false } })) return;
  const existing = await User.findOne({ login: SUPERADMIN_EMAIL });
  if (existing) {
    existing.role = "superadmin";
    existing.isActive = true;
    await existing.save();
    forgetStaff(existing._id);
    console.log(`[roles] ${SUPERADMIN_EMAIL} отримав роль суперадміністратора.`);
    return;
  }
  const password = crypto.randomBytes(9).toString("base64url");
  await User.create({ name: "Суперадміністратор", login: SUPERADMIN_EMAIL, password, role: "superadmin", isActive: true });
  console.log(
    `[roles] Створено суперадміністратора ${SUPERADMIN_EMAIL}. Тимчасовий пароль: ${password} (змініть його в розділі «Адміністратори»).`
  );
}

module.exports = {
  SUPERADMIN_EMAIL,
  BUILTIN_ADMIN_ID,
  PERMISSIONS,
  ROLES,
  STAFF_ROLES,
  normalizeRole,
  isStaffRole,
  permissionsForRole,
  assignableRoles,
  canManageRole,
  rolesCatalog,
  setAuthCookie,
  clearAuthCookie,
  requireStaff,
  can,
  hasPermission,
  staffForClient,
  forgetStaff,
  ensureSuperAdmin,
};
