/** Авторизація через колекцію User у MongoDB (не users.json). */
const User = require("../models/User");
const { getTestingOpen, getStudentVariant } = require("../helpers/examAccess");
const { isServiceAccountUser } = require("../helpers/accountFlags");
const { normalizeVariantNumber } = require("../helpers/variants");
const { getVariantMode } = require("../helpers/variantMode");
const { normalizeComputerNumber, touchComputer, isComputerBlocked } = require("../helpers/computers");
const adminAuth = require("../helpers/adminAuth");
const studentAuth = require("../helpers/studentAuth");
const { encryptPassword } = require("../helpers/passwordVault");
const { verifyPassword, needsRehash, hashPassword } = require("../helpers/passwords");

/** Для адміністраторів: ставить cookie сесії адмінки та повертає роль із правами. */
async function staffSession(req, res, userId, login, role) {
  if (!adminAuth.isStaffRole(role)) return {};
  await adminAuth.setAuthCookie(req, res, userId);
  return adminAuth.staffForClient(adminAuth.staffFrom({ id: userId, login, role }));
}

const FORCE_VARIANT_2_LOGINS = new Set(["test"]);

exports.login = async (req, res) => {
  try {
    const { username, password, variant: variantBody } = req.body;
    const login = String(username || "").trim().toLowerCase();
    // Варіант для учнів задає адміністратор («Доступ учнів»); те, що надіслав браузер учня, ігнорується.
    const adminVariant = await getStudentVariant();
    const hasRequestedVariant = variantBody !== undefined && variantBody !== null && String(variantBody).trim() !== "";
    const requestedVariant = hasRequestedVariant ? normalizeVariantNumber(variantBody) : adminVariant;
    let variant = FORCE_VARIANT_2_LOGINS.has(login) ? 2 : requestedVariant;
    let variantMode = await getVariantMode(variant);
    const passwordText = String(password ?? "");
    if (!login) {
      return res.status(400).json({
        success: false,
        message: "Вкажіть логін і пароль",
      });
    }

    // Службовий вхід в адмінку без прив'язки до БД користувачів.
    if (login === "admin" && adminAuth.checkBuiltinAdminPassword(passwordText)) {
      const staff = await staffSession(req, res, adminAuth.BUILTIN_ADMIN_ID, "admin", "admin");
      await studentAuth.setStudentCookie(req, res, adminAuth.BUILTIN_ADMIN_ID);
      return res.json({
        success: true,
        message: "Логін успішний",
        user: {
          id: "admin",
          username: "admin",
          name: "Адміністратор",
          surname: "",
          class: "",
          electiveSubject: "",
          variant,
          singleSubjectMode: variantMode.singleSubjectMode,
          singleSubject: variantMode.singleSubject || "",
          ...staff,
        },
      });
    }

    const userDoc = await User.findOne({ login, isActive: { $ne: false } });
    const user = userDoc && await verifyPassword(passwordText, userDoc.password) ? userDoc.toObject() : null;

    // Перехешуємо відкритий пароль або хеш зі слабшими параметрами після успішного входу.
    if (user && needsRehash(user.password)) {
      userDoc.password = await hashPassword(passwordText);
      userDoc.passwordEnc = await encryptPassword(passwordText); // пароль відновлюється для адмінки при першому вході
      await userDoc.save();
      user.password = userDoc.password;
    }

    if (user) {
      const roleRaw = user.role && String(user.role).trim() !== "" ? user.role : "student";
      const roleNorm = String(roleRaw).trim().toLowerCase();
      if (!FORCE_VARIANT_2_LOGINS.has(login) && !isServiceAccountUser({ login, role: roleRaw })) {
        variant = adminVariant;
        variantMode = await getVariantMode(variant);
      }
      const computerNumber = normalizeComputerNumber(req.body.computerNumber);
      if (roleNorm === "student" && computerNumber) {
        if (await isComputerBlocked(computerNumber)) {
          return res.status(403).json({
            success: false,
            message: `Комп'ютер № ${computerNumber} заблоковано адміністратором. Зверніться до організатора.`,
          });
        }
        touchComputer(computerNumber, req, {
          lastPage: "login",
          lastLogin: login,
          lastUserName: `${user.surname || ""} ${user.name || ""}`.trim(),
        })
          .then(() => require("./computerController").emitComputerState(computerNumber))
          .catch(() => {});
      }
      if (roleNorm === "student") {
        const open = await getTestingOpen();
        if (!open) {
          return res.status(403).json({
            success: false,
            message: "Тестування зараз закрито. Вхід для учнів недоступний до вказівки адміністратора.",
          });
        }
      }

      const staff = await staffSession(req, res, user._id.toString(), login, roleRaw);
      await studentAuth.setStudentCookie(req, res, user._id.toString());
      res.json({
        success: true,
        message: "Логін успішний",
        user: {
          id: user._id.toString(),
          username: login,
          name: user.name,
          surname: user.surname,
          class: user.class,
          electiveSubject: user.electiveSubject || "",
          role: roleRaw,
          variant,
          singleSubjectMode: variantMode.singleSubjectMode,
          singleSubject: variantMode.singleSubject || "",
          ...staff,
        },
      });
    } else {
      res.status(401).json({
        success: false,
        message: "Невірний логін або пароль",
      });
    }
  } catch (err) {
    console.error("[login]", err);
    res.status(500).json({
      success: false,
      message: "Помилка сервера",
    });
  }
};

// ===== Вхід адміністратора через Google =====
// Потрібна змінна середовища GOOGLE_CLIENT_ID (OAuth client типу «Web application» у Google Cloud).
// Без неї кнопка на сторінці входу не показується, а вхід через Google вимкнено.
function googleClientId() {
  return String(process.env.GOOGLE_CLIENT_ID || "").trim();
}

/** GET /auth/google-config — публічні налаштування кнопки (client id не секретний) */
exports.googleConfig = (req, res) => {
  const clientId = googleClientId();
  res.json(clientId ? { enabled: true, clientId } : { enabled: false });
};

/** Перевіряє ID-токен у Google і повертає його вміст або null. */
async function verifyGoogleIdToken(idToken, clientId) {
  const r = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(idToken));
  if (!r.ok) return null;
  const info = await r.json();
  const issOk = info.iss === "accounts.google.com" || info.iss === "https://accounts.google.com";
  const fresh = Number(info.exp) * 1000 > Date.now();
  const verified = info.email_verified === true || info.email_verified === "true";
  if (info.aud !== clientId || !issOk || !fresh || !verified || !info.email) return null;
  return info;
}

/**
 * POST /login/google — body: { credential } (ID-токен від кнопки Google).
 * Пускає лише тих, чий підтверджений e-mail збігається з логіном активного облікового запису не-учня
 * (адміністратори додаються у розділі «Адміністратори»).
 */
exports.loginWithGoogle = async (req, res) => {
  try {
    const clientId = googleClientId();
    if (!clientId) {
      return res.status(503).json({ success: false, message: "Вхід через Google не налаштовано" });
    }
    const credential = String(req.body?.credential || "").trim();
    if (!credential || credential.length > 4096) {
      return res.status(400).json({ success: false, message: "Немає даних від Google" });
    }
    let info = null;
    try {
      info = await verifyGoogleIdToken(credential, clientId);
    } catch (e) {
      console.error("[loginWithGoogle] verify failed:", e.message);
      return res.status(502).json({ success: false, message: "Не вдалося перевірити вхід у Google. Спробуйте ще раз." });
    }
    if (!info) {
      return res.status(401).json({ success: false, message: "Google не підтвердив вхід" });
    }
    const email = String(info.email).trim().toLowerCase();
    const user = await User.findOne({ login: email, isActive: { $ne: false } }).lean();
    if (!user || !adminAuth.isStaffRole(user.role)) {
      return res.status(403).json({
        success: false,
        message: `Акаунт ${email} не має доступу до адмін-панелі`,
      });
    }
    const staff = await staffSession(req, res, user._id.toString(), email, user.role);
    res.json({
      success: true,
      message: "Логін успішний",
      user: {
        id: user._id.toString(),
        username: email,
        name: user.name,
        surname: user.surname || "",
        class: user.class || "",
        electiveSubject: "",
        role: user.role,
        variant: await getStudentVariant(),
        ...staff,
      },
    });
  } catch (err) {
    console.error("[loginWithGoogle]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** GET /auth/me — поточний адміністратор, його права та довідник ролей (за cookie сесії). */
exports.me = (req, res) => {
  const s = req.staff;
  res.set("Cache-Control", "no-store");
  res.json({
    success: true,
    user: { id: s.id, username: s.login, name: s.name, ...adminAuth.staffForClient(s) },
    roles: adminAuth.rolesCatalog(),
    permissionLabels: adminAuth.PERMISSIONS,
  });
};

/** POST /logout — завершує сесію адмінки. */
exports.logout = (req, res) => {
  adminAuth.clearAuthCookie(req, res);
  studentAuth.clearStudentCookie(req, res);
  res.json({ success: true });
};
