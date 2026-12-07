/**
 * Розбір помилок для учнів.
 *
 * Працює лише тоді, коли адміністратор увімкнув «Розбір помилок» і тестування закрите. Учень входить своїм
 * логіном і паролем на сторінці входу та бачить завершені сесії з правильними відповідями. Якщо одна людина
 * (те саме прізвище та ім'я) писала тест під різними обліковими записами — показуються всі її сесії.
 */
const mongoose = require("mongoose");
const User = require("../models/User");
const Session = require("../models/Session");
const Period = require("../models/Period");
const adminAuth = require("../helpers/adminAuth");
const { getTestingOpen, getReviewOpen } = require("../helpers/examAccess");
const { isServiceAccountUser } = require("../helpers/accountFlags");
const { subjectSlugToDisplay } = require("../helpers/subjectSlugs");
const { scoreWholeTest } = require("../services/scoringService");

const COOKIE_NAME = "nmt_review";
const REVIEW_TTL_MS = 2 * 60 * 60 * 1000;
const CLOSED_MSG = "Розбір помилок зараз недоступний.";

async function reviewAvailable() {
  const [testingOpen, reviewOpen] = await Promise.all([getTestingOpen(), getReviewOpen()]);
  return reviewOpen && !testingOpen;
}

/** Прізвище та ім'я для порівняння: без регістру, зайвих пробілів і різних апострофів. */
function normName(value) {
  return String(value || "")
    .replace(/[’ʼ`‘]/g, "'")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function personKey(user) {
  const surname = normName(user && user.surname);
  const name = normName(user && user.name);
  return surname && name ? `${surname}|${name}` : "";
}

function fullName(user) {
  return `${(user && user.surname) || ""} ${(user && user.name) || ""}`.trim();
}

/** Усі облікові записи тієї самої людини (за прізвищем та іменем); завжди містить сам запис. */
async function accountsOfSamePerson(user) {
  const key = personKey(user);
  if (!key) return [user];
  const all = await User.find().select("surname name login class role").lean();
  const same = all.filter((u) => !isServiceAccountUser(u) && personKey(u) === key);
  return same.some((u) => String(u._id) === String(user._id)) ? same : [user, ...same];
}

/** POST /review/login — body: { username, password } */
exports.login = async (req, res) => {
  try {
    if (!(await reviewAvailable())) {
      return res.status(403).json({ success: false, code: "closed", message: CLOSED_MSG });
    }
    const login = String(req.body?.username || "").trim().toLowerCase();
    const password = String(req.body?.password ?? "");
    if (!login || !password) {
      return res.status(400).json({ success: false, message: "Вкажіть логін і пароль" });
    }
    const userDoc = await User.findOne({ login, isActive: { $ne: false } });
    if (!userDoc) {
      return res.status(401).json({ success: false, message: "Невірний логін або пароль" });
    }
    const passwordOk = await userDoc.comparePassword(password);
    if (passwordOk && userDoc) {
      const stored = String(userDoc.password || "");
      if (!(stored.startsWith("$2a$") || stored.startsWith("$2b$") || stored.startsWith("$2y$"))) {
        userDoc.password = password;
        await userDoc.save();
      }
    }
    const user = passwordOk && userDoc ? userDoc.toObject() : null;
    if (!user || isServiceAccountUser(user)) {
      return res.status(401).json({ success: false, message: "Невірний логін або пароль" });
    }
    const token = await adminAuth.signToken({ r: String(user._id) }, REVIEW_TTL_MS);
    res.append(
      "Set-Cookie",
      `${COOKIE_NAME}=${token}; Max-Age=${Math.floor(REVIEW_TTL_MS / 1000)}; ${adminAuth.cookieAttrs(req)}`
    );
    res.json({ success: true });
  } catch (err) {
    console.error("[review.login]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** POST /review/logout */
exports.logout = (req, res) => {
  res.append("Set-Cookie", `${COOKIE_NAME}=; Max-Age=0; ${adminAuth.cookieAttrs(req)}`);
  res.json({ success: true });
};

/** Лише для учня, що увійшов у розбір, і лише поки розбір відкрито. Кладе запис у req.reviewUser. */
exports.requireReview = async (req, res, next) => {
  try {
    if (!(await reviewAvailable())) {
      return res.status(403).json({ success: false, code: "closed", message: CLOSED_MSG });
    }
    const data = await adminAuth.verifyToken(adminAuth.readCookie(req, COOKIE_NAME));
    const userId = data && data.r ? String(data.r) : "";
    const user = mongoose.isValidObjectId(userId)
      ? await User.findOne({ _id: userId, isActive: { $ne: false } }).select("surname name login class role").lean()
      : null;
    if (!user || isServiceAccountUser(user)) {
      return res.status(401).json({ success: false, code: "auth", message: "Увійдіть ще раз" });
    }
    req.reviewUser = user;
    next();
  } catch (err) {
    console.error("[requireReview]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

function sumValues(obj) {
  if (!obj || typeof obj !== "object") return 0;
  return Object.values(obj).reduce((t, v) => t + (Number(v) || 0), 0);
}

/** GET /review/sessions — завершені сесії цієї людини (усі її облікові записи), новіші зверху */
exports.listSessions = async (req, res) => {
  try {
    const accounts = await accountsOfSamePerson(req.reviewUser);
    const byId = new Map(accounts.map((u) => [String(u._id), u]));
    const sessions = await Session.find({ userId: { $in: accounts.map((u) => u._id) }, status: "finished" })
      .select("userId startedAt finishedAt variant periodId annulled scores maxScores")
      .sort({ finishedAt: -1, _id: -1 })
      .lean();
    const periodIds = [...new Set(sessions.map((s) => (s.periodId ? String(s.periodId) : "")).filter(Boolean))];
    const periods = periodIds.length ? await Period.find({ _id: { $in: periodIds } }).select("year name").lean() : [];
    const periodName = new Map(periods.map((p) => [String(p._id), `${p.year} · ${p.name}`]));

    res.set("Cache-Control", "no-store");
    res.json({
      success: true,
      student: { fullName: fullName(req.reviewUser), className: req.reviewUser.class || "" },
      sessions: sessions.map((s) => {
        const account = byId.get(String(s.userId)) || {};
        const hasScores = s.scores && typeof s.scores === "object";
        return {
          id: String(s._id),
          finishedAt: s.finishedAt || null,
          startedAt: s.startedAt || null,
          variant: Number(s.variant) || 1,
          period: periodName.get(String(s.periodId || "")) || "",
          login: account.login || "",
          className: account.class || "",
          annulled: !!s.annulled,
          score: hasScores ? sumValues(s.scores) : null,
          maxScore: hasScores ? sumValues(s.maxScores) : null,
        };
      }),
    });
  } catch (err) {
    console.error("[review.listSessions]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** GET /review/sessions/:id — розбір однієї сесії: бали за предметами та кожне питання з правильною відповіддю */
exports.getSession = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ success: false, message: "Сесію не знайдено" });
    const accounts = await accountsOfSamePerson(req.reviewUser);
    const session = await Session.findOne({
      _id: id,
      userId: { $in: accounts.map((u) => u._id) },
      status: "finished",
    })
      .select("userId finishedAt variant annulled questions answers manualReview scores maxScores adminReport")
      .lean();
    if (!session) return res.status(404).json({ success: false, message: "Сесію не знайдено" });

    const admin = require("./adminController");
    let answers = admin.buildDetailedAnswersFromSession(session);
    if (!answers.length && Array.isArray(session.adminReport?.answers)) answers = session.adminReport.answers;

    // бали: збережені під час завершення, інакше рахуємо зараз (сесію могли завершити з адмінки)
    let scores = session.scores;
    let maxScores = session.maxScores;
    if (!scores || typeof scores !== "object") {
      try {
        const scoring = await scoreWholeTest(session, admin.getSessionAnswersObject(session));
        scores = session.annulled ? {} : scoring.scores;
        maxScores = scoring.maxScores;
      } catch (e) {
        console.error("[review.getSession] scoring failed", id, e.message);
        scores = null;
        maxScores = null;
      }
    }
    const subjects = maxScores
      ? Object.keys(maxScores).map((slug) => ({
          slug,
          name: subjectSlugToDisplay(slug) || slug,
          score: Number((scores || {})[slug]) || 0,
          maxScore: Number(maxScores[slug]) || 0,
        }))
      : [];

    res.set("Cache-Control", "no-store");
    res.json({
      success: true,
      session: {
        id,
        finishedAt: session.finishedAt || null,
        variant: Number(session.variant) || 1,
        annulled: !!session.annulled,
        score: maxScores ? sumValues(scores) : null,
        maxScore: maxScores ? sumValues(maxScores) : null,
        subjects,
      },
      answers: answers.map(({ reviewed, ...a }) => a),
    });
  } catch (err) {
    console.error("[review.getSession]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};
