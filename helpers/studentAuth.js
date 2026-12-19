/**
 * Сесія учня: підписаний httpOnly-cookie з id користувача, що встановлюється під час входу.
 * Маршрути тестування вимагають цей cookie й перевіряють, що сесія тесту належить саме цьому користувачеві.
 * Токен має поле `s`, тому він не підходить ні для cookie адмінки (поле `u`), ні для розбору помилок (поле `r`).
 */
const mongoose = require("mongoose");
const adminAuth = require("./adminAuth");

const COOKIE_NAME = "nmt_student";
const TTL_MS = 12 * 60 * 60 * 1000;

async function setStudentCookie(req, res, userId) {
  const token = await adminAuth.signToken({ s: String(userId) }, TTL_MS);
  res.append("Set-Cookie", `${COOKIE_NAME}=${token}; Max-Age=${Math.floor(TTL_MS / 1000)}; ${adminAuth.cookieAttrs(req)}`);
}

function clearStudentCookie(req, res) {
  res.append("Set-Cookie", `${COOKIE_NAME}=; Max-Age=0; ${adminAuth.cookieAttrs(req)}`);
}

/** id користувача з cookie запиту або "" */
async function studentIdFromRequest(req) {
  const data = await adminAuth.verifyToken(adminAuth.readCookie(req, COOKIE_NAME));
  return data && data.s ? String(data.s) : "";
}

function deny(res, status, message) {
  return res.status(status).json({ success: false, code: status === 401 ? "auth" : "forbidden", message });
}

/** Лише для користувача, що увійшов. Кладе id у req.studentId. */
async function requireStudent(req, res, next) {
  try {
    const id = await studentIdFromRequest(req);
    if (!id) return deny(res, 401, "Увійдіть до системи знову");
    req.studentId = id;
    next();
  } catch (err) {
    console.error("[requireStudent]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
}

/**
 * Власник сесії тесту: id сесії беремо з body.sessionId, params.id/sessionId або query.sessionId.
 * `loadSession(id)` повертає { userId, isFinished, status } або null (за замовчуванням — модель Session).
 * options.requireFinished — віддавати лише завершену сесію (результат).
 */
function requireSessionOwner(options = {}) {
  const loadSession =
    options.loadSession ||
    ((id) => require("../models/Session").findById(id).select("userId isFinished status").lean());
  return async (req, res, next) => {
    try {
      const studentId = req.studentId || (await studentIdFromRequest(req));
      if (!studentId) return deny(res, 401, "Увійдіть до системи знову");
      req.studentId = studentId;
      const sessionId = String(
        (req.body && req.body.sessionId) ||
          (req.params && (req.params.sessionId || req.params.id)) ||
          (req.query && req.query.sessionId) ||
          ""
      );
      if (!mongoose.isValidObjectId(sessionId)) return res.status(404).json({ success: false });
      const session = await loadSession(sessionId);
      if (!session) return res.status(404).json({ success: false });
      if (String(session.userId) !== studentId) return deny(res, 403, "Ця сесія належить іншому користувачеві");
      if (options.requireFinished && !(session.isFinished || session.status === "finished")) {
        return deny(res, 403, "Результат буде доступний після завершення тесту");
      }
      next();
    } catch (err) {
      console.error("[requireSessionOwner]", err);
      res.status(500).json({ success: false, message: "Помилка сервера" });
    }
  };
}

/** Для маршрутів, де користувач передається в body.userId (старт сесії, вибір предмета). */
async function requireSelf(req, res, next) {
  try {
    const studentId = await studentIdFromRequest(req);
    if (!studentId) return deny(res, 401, "Увійдіть до системи знову");
    req.studentId = studentId;
    if (String(req.body && req.body.userId) !== studentId) return deny(res, 403, "Дія дозволена лише для власного облікового запису");
    next();
  } catch (err) {
    console.error("[requireSelf]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
}

module.exports = {
  COOKIE_NAME,
  setStudentCookie,
  clearStudentCookie,
  studentIdFromRequest,
  requireStudent,
  requireSessionOwner,
  requireSelf,
};
