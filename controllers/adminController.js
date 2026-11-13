/**
 * Адмінка: імпорт учнів, таблиця результатів, експорт Excel.
 */

const mongoose = require("mongoose");
const XLSX = require("xlsx");

const Session = require("../models/Session");
const User = require("../models/User");
const {
  normalizeSubjectSlug,
  subjectSlugToDisplay,
} = require("../helpers/subjectSlugs");
const { splitFullName, generatePassword } = require("../helpers/studentImport");
const { buildStudentCardsPdf, resolveSiteUrl } = require("../helpers/studentCardsPdf");
const ExamSettings = require("../models/ExamSettings");
const {
  getTestingOpen,
  getReviewOpen,
  setReviewOpen,
  setTestingOpen,
  getStudentVariant,
  setStudentVariant,
  getAccessCodes,
  setAccessCodes,
  isValidAccessCode,
} = require("../helpers/examAccess");
const { normalizeVariantNumber, isValidVariantNumber, isBuiltinVariant } = require("../helpers/variants");
const { periodFromReq, getCurrentPeriodId, ensureDefaultPeriod } = require("../helpers/periods");
const Period = require("../models/Period");
const { scoreWholeTest } = require("../services/scoringService");
const { openAnswersEquivalent } = require("../helpers/openAnswerCompare");
const {
  historySingleChoiceEqual,
  historyMatchRecordsEqual,
  historySequenceEqual,
  historyMultiSelectEqual,
  normalizeHistoryString,
} = require("../helpers/historyAnswerNormalize");

/** Предмети за вибором, наявні в симуляції (як у test.js ELECTIVE_CHOICES available). */
const ALLOWED_ELECTIVE_SLUGS = new Set([
  "biology",
  "geography",
  "physics",
  "chemistry",
  "ukr_literature",
  "english",
]);

const MAX_SESSION_HOURS = 6;
const MAX_SESSION_MS = MAX_SESSION_HOURS * 60 * 60 * 1000;

function getSessionElapsedSeconds(session) {
  if (!session || !session.startedAt) return 0;
  const startTime = new Date(session.startedAt).getTime();
  const now = Date.now();
  return Math.floor((now - startTime) / 1000);
}

function getSessionTimeRemainingSeconds(session) {
  if (!session || !session.startedAt) return MAX_SESSION_HOURS * 3600;
  const elapsed = getSessionElapsedSeconds(session);
  const maxSeconds = MAX_SESSION_HOURS * 3600;
  return Math.max(0, maxSeconds - elapsed);
}

function isSessionTimeExpired(session) {
  return getSessionTimeRemainingSeconds(session) <= 0;
}

function normalizeText(v) {
  return String(v ?? "")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function answerIsFilled(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

function parseStoredAnswer(value) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text) return value;
  if (
    (text.startsWith("{") && text.endsWith("}")) ||
    (text.startsWith("[") && text.endsWith("]"))
  ) {
    try {
      return JSON.parse(text);
    } catch {
      return value;
    }
  }
  return value;
}

function isForcedIncorrectAnswer(value) {
  return !!(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    value.__adminForcedIncorrect === true
  );
}

function unwrapForcedIncorrectAnswer(value) {
  return isForcedIncorrectAnswer(value) ? value.original : value;
}

function isForcedIncorrectElement(value) {
  return !!(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    value.__adminForcedIncorrectElement === true
  );
}

function unwrapForcedIncorrectElement(value) {
  return isForcedIncorrectElement(value) ? value.original : value;
}

function unwrapAdminForcedValueDeep(value) {
  const top = unwrapForcedIncorrectAnswer(value);
  const next = unwrapForcedIncorrectElement(top);
  if (Array.isArray(next)) {
    return next.map((x) => unwrapAdminForcedValueDeep(x));
  }
  if (next && typeof next === "object") {
    const out = {};
    Object.entries(next).forEach(([k, v]) => {
      out[k] = unwrapAdminForcedValueDeep(v);
    });
    return out;
  }
  return next;
}

function formatAnswerForAdmin(answer) {
  const visibleAnswer = unwrapAdminForcedValueDeep(answer);
  if (!answerIsFilled(visibleAnswer)) return "—";
  if (typeof visibleAnswer === "object") {
    if (Array.isArray(visibleAnswer)) return visibleAnswer.map((x) => String(x)).join(", ");
    return Object.entries(visibleAnswer)
      .map(([k, v]) => `${k} -> ${v}`)
      .join(", ");
  }
  return String(visibleAnswer).trim();
}

function areMatchAnswersEqual(userAnswer, correctAnswer) {
  if (
    userAnswer === null ||
    typeof userAnswer !== "object" ||
    Array.isArray(userAnswer) ||
    correctAnswer === null ||
    typeof correctAnswer !== "object" ||
    Array.isArray(correctAnswer)
  ) {
    return false;
  }
  const userKeys = Object.keys(userAnswer).sort();
  const correctKeys = Object.keys(correctAnswer).sort();
  if (userKeys.length !== correctKeys.length) return false;
  for (let i = 0; i < userKeys.length; i++) {
    if (userKeys[i] !== correctKeys[i]) return false;
    if (normalizeText(userAnswer[userKeys[i]]) !== normalizeText(correctAnswer[userKeys[i]])) {
      return false;
    }
  }
  return true;
}

function arraysEqualOrdered(userArr, correctArr) {
  if (!Array.isArray(userArr) || !Array.isArray(correctArr)) return false;
  if (userArr.length !== correctArr.length) return false;
  for (let i = 0; i < userArr.length; i++) {
    if (String(userArr[i]) !== String(correctArr[i])) return false;
  }
  return true;
}

function multiSelectAnswersEqual(userAnswer, correct) {
  if (!Array.isArray(userAnswer) || !Array.isArray(correct)) return false;
  if (userAnswer.length !== correct.length) return false;
  const u = [...userAnswer].map((x) => normalizeText(x)).sort();
  const c = [...correct].map((x) => normalizeText(x)).sort();
  return u.every((v, i) => v === c[i]);
}

function isAnswerCorrect(question, userAnswer) {
  if (isForcedIncorrectAnswer(userAnswer)) return false;
  if (!question || !answerIsFilled(userAnswer)) return false;
  const t = String(question.type || "").trim();
  const correct =
    question.correct !== undefined && question.correct !== null
      ? question.correct
      : question.correctAnswer;

  const hist = normalizeSubjectSlug(question.subject) === "history";

  if (!t || t === "single" || t === "single_choice") {
    if (hist) return historySingleChoiceEqual(userAnswer, correct);
    return normalizeText(userAnswer) === normalizeText(correct);
  }
  if (t === "open" || t === "open_numeric" || t === "number") {
    if (hist) {
      return openAnswersEquivalent(normalizeHistoryString(userAnswer), normalizeHistoryString(correct));
    }
    return normalizeText(userAnswer) === normalizeText(correct);
  }
  if (t === "structured_open" || t === "match" || t === "matching" || t === "cloze_matching") {
    if (correct !== null && typeof correct === "object" && !Array.isArray(correct)) {
      const normalizedUser =
        userAnswer && typeof userAnswer === "object" && !Array.isArray(userAnswer)
          ? Object.fromEntries(
              Object.entries(userAnswer).map(([k, v]) => [k, unwrapForcedIncorrectElement(v)])
            )
          : userAnswer;
      return hist ? historyMatchRecordsEqual(normalizedUser, correct) : areMatchAnswersEqual(normalizedUser, correct);
    }
    if (hist) return normalizeHistoryString(userAnswer) === normalizeHistoryString(correct);
    return normalizeText(userAnswer) === normalizeText(correct);
  }
  if (t === "sequence") {
    if (hist) return historySequenceEqual(userAnswer, correct);
    return arraysEqualOrdered(userAnswer, correct);
  }
  if (t === "multi_select") {
    if (hist) return historyMultiSelectEqual(userAnswer, correct);
    return multiSelectAnswersEqual(userAnswer, correct);
  }
  return false;
}

function getSessionAnswersObject(session) {
  if (!session) return {};
  const raw = session.answers;
  if (raw instanceof Map) {
    return Object.fromEntries([...raw.entries()].map(([k, v]) => [k, parseStoredAnswer(v)]));
  }
  if (raw && typeof raw === "object") {
    const out = {};
    Object.entries(raw).forEach(([k, v]) => {
      out[k] = parseStoredAnswer(v);
    });
    return out;
  }
  return {};
}

function getSessionManualReviewObject(session) {
  if (!session) return {};
  const raw = session.manualReview;
  if (raw instanceof Map) {
    return Object.fromEntries([...raw.entries()].map(([k, v]) => [k, String(v) === "1"]));
  }
  if (raw && typeof raw === "object") {
    const out = {};
    Object.entries(raw).forEach(([k, v]) => {
      out[k] = String(v) === "1" || v === true;
    });
    return out;
  }
  return {};
}

function mapQuestionOptions(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((o) =>
      o && typeof o === "object"
        ? { key: String(o.key ?? ""), text: String(o.text ?? ""), html: o.html ? String(o.html) : "", image: o.image ? String(o.image) : "" }
        : { key: "", text: String(o ?? ""), html: "", image: "" }
    )
    .slice(0, 40);
}

exports.buildDetailedAnswersFromSession = buildDetailedAnswersFromSession;
exports.getSessionAnswersObject = getSessionAnswersObject;

function buildDetailedAnswersFromSession(session) {
  const answersMap = getSessionAnswersObject(session);
  const reviewMap = getSessionManualReviewObject(session);
  const questions = Array.isArray(session?.questions) ? session.questions : [];
  return questions
    .filter((q) => q && q.id != null)
    .slice()
    .sort((a, b) => Number(a.questionNumber || 0) - Number(b.questionNumber || 0))
    .map((q) => {
      const userRaw = answersMap[String(q.id)];
      const hasUserAnswer = answerIsFilled(userRaw);
      const correct = isAnswerCorrect(q, userRaw);
      const correctRaw = q.correct !== undefined && q.correct !== null ? q.correct : q.correctAnswer;
      const matchPairs =
        correctRaw &&
        typeof correctRaw === "object" &&
        !Array.isArray(correctRaw) &&
        userRaw &&
        typeof userRaw === "object" &&
        !Array.isArray(userRaw)
          ? Object.keys(correctRaw).map((key) => {
              const userPairRaw = userRaw[key];
              const userPairValue = unwrapForcedIncorrectElement(userPairRaw);
              const correctPairValue = correctRaw[key];
              const pairCorrect =
                !isForcedIncorrectElement(userPairRaw) &&
                normalizeText(userPairValue) === normalizeText(correctPairValue);
              return {
                key: String(key),
                userValue: formatAnswerForAdmin(userPairValue),
                correctValue: formatAnswerForAdmin(correctPairValue),
                correct: pairCorrect,
              };
            })
          : [];
      return {
        questionId: String(q.id),
        questionNumber: Number(q.questionNumber) || null,
        subject: subjectSlugToDisplay(String(q.subject || "")) || String(q.subject || "—"),
        type: String(q.type || ""),
        // дані для показу самого питання у вікні адмінки (HTML рендериться на клієнті після очищення)
        questionHtml:
          typeof q.htmlText === "string" && q.htmlText.trim()
            ? q.htmlText
            : q.questionStemUseHtml
            ? String(q.questionText || "")
            : "",
        afterHtml: String(q.questionTextAfterImage || ""),
        instructionHtml: String(q.instructionHtml || ""),
        images: [q.imagePath, ...(Array.isArray(q.images) ? q.images : [])].filter((x) => typeof x === "string" && x),
        options: mapQuestionOptions(q.options),
        leftItems: mapQuestionOptions(q.leftItems),
        rightItems: mapQuestionOptions(q.rightItems),
        items: mapQuestionOptions(q.items),
        question: String(q.questionText || q.question || "").trim() || "—",
        userAnswer: formatAnswerForAdmin(userRaw),
        correctAnswer: formatAnswerForAdmin(
          q.correct !== undefined && q.correct !== null ? q.correct : q.correctAnswer
        ),
        status: hasUserAnswer ? (correct ? "правильно" : "неправильно") : "не відповів",
        reviewed: reviewMap[String(q.id)] === true,
        matchPairs,
      };
    });
}

function sumScoresForKeys(scores, keys) {
  if (!scores || typeof scores !== "object") return 0;
  return keys.reduce((t, k) => {
    if (!k) return t;
    return t + (Number(scores[k]) || 0);
  }, 0);
}

function formatDateUk(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("uk-UA");
}

function toIsoString(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function scoreBySlug(scores, slug) {
  if (!scores || typeof scores !== "object") return 0;
  return Number(scores[slug] || 0);
}

function maxScoreBySlug(maxScores, slug) {
  if (!maxScores || typeof maxScores !== "object") return 0;
  return Number(maxScores[slug] || 0);
}

function getQuestionCorrectValue(question) {
  if (!question || typeof question !== "object") return undefined;
  if (question.correct !== undefined && question.correct !== null) return question.correct;
  if (question.correctAnswer !== undefined && question.correctAnswer !== null) return question.correctAnswer;
  return undefined;
}

function answerToStoredString(value) {
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  if (value === undefined || value === null) return "";
  return String(value);
}

function buildStoredIncorrectAnswerValue(currentAnswer) {
  return {
    __adminForcedIncorrect: true,
    original: currentAnswer,
  };
}

function buildStoredIncorrectPairValue(currentValue) {
  return {
    __adminForcedIncorrectElement: true,
    original: currentValue,
  };
}

function buildSubjectResultsFromScoring(sessionObj, scoring) {
  const byQuestion = Array.isArray(scoring?.scoringBreakdown?.byQuestion)
    ? scoring.scoringBreakdown.byQuestion
    : [];
  const questions = Array.isArray(sessionObj?.questions) ? sessionObj.questions : [];
  const questionById = new Map(
    questions
      .filter((q) => q && q.id != null)
      .map((q) => [String(q.id), q])
  );
  const subjectResults = {};
  byQuestion.forEach((item) => {
    const q = questionById.get(String(item.questionId || ""));
    const subjectName =
      subjectSlugToDisplay(String(q?.subject || "")) || String(q?.subject || "—");
    if (!subjectResults[subjectName]) {
      subjectResults[subjectName] = { totalAnswered: 0, correct: 0, wrong: 0, score: 0 };
    }
    if (item.answered) subjectResults[subjectName].totalAnswered += 1;
    if (item.fullyCorrect) subjectResults[subjectName].correct += 1;
    else subjectResults[subjectName].wrong += 1;
    subjectResults[subjectName].score += Number(item.points || 0);
  });
  return subjectResults;
}

async function applyScoringToSession(session, updatedAnswersObj) {
  const sessionObj = session.toObject();
  const scoring = await scoreWholeTest(sessionObj, updatedAnswersObj);
  const subjectResults = buildSubjectResultsFromScoring(sessionObj, scoring);
  const questions = Array.isArray(session.questions) ? session.questions : [];

  session.scores = scoring.scores;
  session.maxScores = scoring.maxScores;
  session.scoringBreakdown = scoring.scoringBreakdown;
  session.subjectResults = subjectResults;
  session.adminReport = {
    ...(session.adminReport && typeof session.adminReport === "object" ? session.adminReport : {}),
    sessionId: session._id.toString(),
    userId:
      session.userId && session.userId.toString
        ? session.userId.toString()
        : String(session.userId || ""),
    startedAt: session.startedAt || null,
    finishedAt: session.finishedAt || null,
    subjectResults,
    answers: buildDetailedAnswersFromSession({
      questions,
      answers: updatedAnswersObj,
    }),
  };
}

async function buildAdminRowFromSession(s, opts = {}) {
  const item = s.adminReport || {};
  const userId = item.userId ?? s.userId;
  let user = null;
  if (opts.usersById) {
    user = opts.usersById.get(String(userId)) || null;
  } else if (userId && mongoose.isValidObjectId(String(userId))) {
    user = await User.findById(userId).lean();
  }
  // Лёгкий режим (список): збережені бали, без читання questions/answers.
  // Для анульованих та старих/імпортованих сесій без збережених балів — повний перерахунок.
  let light = !!opts.light && !s.annulled && s.scores && s.maxScores && s.scoringBreakdown;
  if (opts.light && !light) {
    const full = await Session.findById(s._id).select("-adminReport.answers").lean();
    if (full) s = full;
  }
  let liveScoring;
  if (light) {
    const bd = s.scoringBreakdown || {};
    liveScoring = {
      scores: s.scores,
      maxScores: s.maxScores,
      totalScore: bd.totalScore != null ? bd.totalScore : sumScoresForKeys(s.scores, Object.keys(s.scores)),
      maxScore: bd.maxScore != null ? bd.maxScore : sumScoresForKeys(s.maxScores, Object.keys(s.maxScores)),
    };
  } else {
    liveScoring = await scoreWholeTest(s, getSessionAnswersObject(s));
  }
  const scores = liveScoring.scores && typeof liveScoring.scores === "object" ? liveScoring.scores : {};
  const maxScores =
    liveScoring.maxScores && typeof liveScoring.maxScores === "object" ? liveScoring.maxScores : {};
  const electiveSlug = normalizeSubjectSlug(user?.electiveSubject || "");
  const block1Score = sumScoresForKeys(scores, ["ukr_language", "math"]);
  const block1MaxScore = sumScoresForKeys(maxScores, ["ukr_language", "math"]);
  const block2Keys = ["history"];
  if (electiveSlug) block2Keys.push(electiveSlug);
  const block2Score = sumScoresForKeys(scores, block2Keys);
  const block2MaxScore = sumScoresForKeys(maxScores, block2Keys);

  const totalScore = Number(liveScoring.totalScore || 0);
  const totalMaxScore = Number(liveScoring.maxScore || 0);
  const questions = Array.isArray(s.questions) ? s.questions : [];
  const manualReviewMap = getSessionManualReviewObject(s);
  const manualReviewedCount = light
    ? Object.values(manualReviewMap).filter((v) => v === true).length
    : questions.reduce((acc, q) => {
        const qid = String(q?.id || "").trim();
        if (!qid) return acc;
        return acc + (manualReviewMap[qid] === true ? 1 : 0);
      }, 0);
  const manualReviewTotal = light ? Number(s.questionsCount) || 0 : questions.length;

  const surname = item.surname || user?.surname || "";
  const name = item.name || user?.name || "";
  const fullName = `${surname} ${name}`.trim() || "—";

  const rawStatus = String(s.status || "").trim();
  const status = s.annulled
    ? rawStatus
      ? `${rawStatus} (анульовано)`
      : "анульовано"
    : rawStatus || "—";

  return {
    sessionId: item.sessionId ?? s._id.toString(),
    periodId: s.periodId ? String(s.periodId) : "",
    computerNumber: s.computerNumber || "",
    userId: userId != null ? String(userId) : "",
    login: user?.login || "—",
    fullName,
    surname,
    name,
    className: item.class || user?.class || "—",
    electiveSubject: electiveSlug ? subjectSlugToDisplay(electiveSlug) : user?.electiveSubject || "—",
    electiveSlug,
    variant: normalizeVariantNumber(s.variant),
    ukrScore: scoreBySlug(scores, "ukr_language"),
    ukrMaxScore: maxScoreBySlug(maxScores, "ukr_language"),
    mathScore: scoreBySlug(scores, "math"),
    mathMaxScore: maxScoreBySlug(maxScores, "math"),
    historyScore: scoreBySlug(scores, "history"),
    historyMaxScore: maxScoreBySlug(maxScores, "history"),
    electiveScore: scoreBySlug(scores, electiveSlug),
    electiveMaxScore: maxScoreBySlug(maxScores, electiveSlug),
    block1Score,
    block1MaxScore,
    block2Score,
    block2MaxScore,
    totalScore,
    totalMaxScore,
    manualReviewedCount,
    manualReviewTotal,
    manualReviewComplete: manualReviewTotal > 0 && manualReviewedCount >= manualReviewTotal,
    finishedAt: item.finishedAt || s.finishedAt || null,
    startedAt: item.startedAt || s.startedAt || null,
    status,
    subjectResults: item.subjectResults || s.subjectResults || {},
    answers: opts.omitAnswers ? [] : Array.isArray(item.answers) ? item.answers : [],
  };
}

/** Один запит замість N: користувачі для списку сесій. */
async function loadUsersMap(sessions) {
  const ids = new Set();
  sessions.forEach((s) => {
    const id = (s.adminReport && s.adminReport.userId) ?? s.userId;
    if (id && mongoose.isValidObjectId(String(id))) ids.add(String(id));
  });
  if (!ids.size) return new Map();
  const users = await User.find({ _id: { $in: [...ids] } })
    .select("login surname name class electiveSubject")
    .lean();
  return new Map(users.map((u) => [String(u._id), u]));
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Умова пошуку по користувачу: ім'я, прізвище, логін, клас (підрядок, без регістру). */
function userSearchFilter(q) {
  const rx = new RegExp(escapeRegex(q), "i");
  return { $or: [{ name: rx }, { surname: rx }, { login: rx }, { class: rx }] };
}

/** GET /admin/results — розширені поля + сумісність зі старою таблицею */
exports.getAdminResults = async (req, res) => {
  const t0 = Date.now();
  try {
    const filter = {
      status: "finished",
      $or: [{ adminReport: { $ne: null } }, { subjectResults: { $ne: null } }],
    };
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 0, 0), 500);
    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);
    const periodId = periodFromReq(req);
    if (periodId) filter.periodId = periodId;
    const q = String(req.query.q || "").trim().slice(0, 100);
    const fStatus = String(req.query.status || "");
    const fVariant = String(req.query.variant || "");
    const fClass = String(req.query.cls || "").trim().slice(0, 30);
    const fElective = String(req.query.elective || "").trim().slice(0, 40);
    const sortKey = String(req.query.sort || "");
    const sortDir = String(req.query.dir || "") === "asc" ? 1 : -1;

    const and = [];
    const idCond = (ids) => {
      const strIds = ids.map(String);
      return [{ userId: { $in: ids } }, { "adminReport.userId": { $in: [...ids, ...strIds] } }];
    };

    // Пошук: кожне слово має збігтися з ПІБ/логіном/класом (слова можна вводити в будь-якому порядку)
    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean).slice(0, 5);
      const matched = await User.find({
        $and: tokens.map((t) => userSearchFilter(t)),
      })
        .select("_id")
        .limit(2000)
        .lean();
      const ids = matched.map((u) => u._id);
      const nameCond = {
        $and: tokens.map((t) => {
          const rx = new RegExp(escapeRegex(t), "i");
          return { $or: [{ "adminReport.surname": rx }, { "adminReport.name": rx }] };
        }),
      };
      and.push({ $or: [...idCond(ids), nameCond] });
    }

    // Фільтри за колонками
    if (fStatus === "annulled") and.push({ annulled: true });
    else if (fStatus === "finished") and.push({ annulled: { $ne: true } });
    if (fVariant === "1") and.push({ $or: [{ variant: 1 }, { variant: { $exists: false } }, { variant: null }] });
    else if (/^[0-9]+$/.test(fVariant)) and.push({ variant: Number(fVariant) });
    if (fClass || fElective) {
      const uf = {};
      if (fClass) uf.class = new RegExp(escapeRegex(fClass), "i");
      if (fElective) {
        const slug = normalizeSubjectSlug(fElective);
        uf.electiveSubject = { $in: [fElective, slug, subjectSlugToDisplay(slug)].filter(Boolean) };
      }
      const matched = await User.find(uf).select("_id").limit(5000).lean();
      and.push({ $or: idCond(matched.map((u) => u._id)) });
    }
    if (and.length) filter.$and = and;

    // Сортування за колонкою (на сервері, бо дані підвантажуються порціями)
    const SORT_FIELDS = {
      variant: "variant",
      ukr: "scores.ukr_language",
      math: "scores.math",
      history: "scores.history",
      total: "scoringBreakdown.totalScore",
      finished: "finishedAt",
      status: "annulled",
    };
    const USER_SORT = {
      name: { $toLower: { $concat: [
        { $ifNull: ["$adminReport.surname", { $ifNull: [{ $arrayElemAt: ["$_u.surname", 0] }, ""] }] }, " ",
        { $ifNull: ["$adminReport.name", { $ifNull: [{ $arrayElemAt: ["$_u.name", 0] }, ""] }] },
      ] } },
      class: { $toLower: { $ifNull: [{ $arrayElemAt: ["$_u.class", 0] }, ""] } },
      login: { $toLower: { $ifNull: [{ $arrayElemAt: ["$_u.login", 0] }, ""] } },
      elective: { $toLower: { $ifNull: [{ $arrayElemAt: ["$_u.electiveSubject", 0] }, ""] } },
    };
    const customSort = !!(SORT_FIELDS[sortKey] || USER_SORT[sortKey]);

    let sessions;
    if (limit) {
      const heavy = { $project: { questions: 0, answers: 0, "adminReport.answers": 0, "scoringBreakdown.byQuestion": 0 } };
      const countQ = { $addFields: { questionsCount: { $size: { $ifNull: ["$questions", []] } } } };
      let pipeline;
      if (!customSort) {
        // стандартний порядок — за індексом (finishedAt), найшвидший
        pipeline = [
          { $match: filter },
          { $sort: { finishedAt: -1, _id: -1 } },
          { $skip: skip },
          { $limit: limit + 1 }, // limit+1 — щоб дізнатись, чи є ще записи, без повного countDocuments
          countQ,
          heavy,
        ];
      } else if (SORT_FIELDS[sortKey]) {
        pipeline = [
          { $match: filter },
          countQ,
          heavy,
          { $sort: { [SORT_FIELDS[sortKey]]: sortDir, _id: -1 } },
          { $skip: skip },
          { $limit: limit + 1 },
        ];
      } else {
        pipeline = [
          { $match: filter },
          countQ,
          heavy,
          {
            $lookup: {
              from: User.collection.name,
              localField: "userId",
              foreignField: "_id",
              as: "_u",
              pipeline: [{ $project: { surname: 1, name: 1, class: 1, login: 1, electiveSubject: 1 } }],
            },
          },
          { $addFields: { _sortVal: USER_SORT[sortKey] } },
          { $sort: { _sortVal: sortDir, _id: -1 } },
          { $skip: skip },
          { $limit: limit + 1 },
          { $project: { _u: 0, _sortVal: 0 } },
        ];
      }
      let agg = Session.aggregate(pipeline).allowDiskUse(true);
      if (customSort) agg = agg.collation({ locale: "uk", strength: 2 });
      sessions = await agg;
    } else {
      sessions = await Session.find(filter)
        .select("-adminReport.answers")
        .sort({ finishedAt: -1, _id: -1 })
        .allowDiskUse(true)
        .lean();
    }
    const hasMore = limit ? sessions.length > limit : false;
    if (hasMore) sessions = sessions.slice(0, limit);
    // загальна кількість: для списку без пошуку — з кешованих лічильників
    let total = null;
    if (!q && !and.length && limit) {
      try {
        total = (await require("../helpers/adminStats").getStats(periodId)).results;
      } catch (_) {
        total = null;
      }
    }

    const usersById = await loadUsersMap(sessions);
    const rows = await Promise.all(
      sessions.map(async (session) => {
        try {
          return { row: await buildAdminRowFromSession(session, { usersById, omitAnswers: true, light: !!limit }) };
        } catch (err) {
          console.error(
            "[getAdminResults] Failed to build session row",
            session?._id?.toString?.() || "unknown",
            err
          );
          return { row: null };
        }
      })
    );
    const results = rows.filter((item) => item.row).map((item) => item.row);

    res.json({
      success: true,
      results,
      hasMore,
      ms: Date.now() - t0,
      total: total != null ? total : skip + results.length + (hasMore ? 1 : 0),
    });
  } catch (err) {
    console.error("[getAdminResults]", err);
    res.status(500).json({ success: false, results: [] });
  }
};

const CORE_SUBJECT_ORDER = ["ukr_language", "math", "history"];

/** Чи збігається хоча б одна пара у завданні на відповідність (часткова відповідь). */
function isAnswerPartiallyCorrect(question, userAnswer) {
  const correct = getQuestionCorrectValue(question);
  if (
    !correct || typeof correct !== "object" || Array.isArray(correct) ||
    !userAnswer || typeof userAnswer !== "object" || Array.isArray(userAnswer) ||
    isForcedIncorrectAnswer(userAnswer)
  ) {
    return false;
  }
  return Object.keys(correct).some((key) => {
    const raw = userAnswer[key];
    if (raw === undefined || raw === null || isForcedIncorrectElement(raw)) return false;
    return normalizeText(raw) !== "" && normalizeText(raw) === normalizeText(correct[key]);
  });
}

/**
 * Позначки відповідей за предметами для таблиці активних сесій.
 * marks — рядок по одному символу на питання: "1" правильно, "0" неправильно, "p" частково, "-" без відповіді.
 */
function buildSubjectMarks(questions, answersMap) {
  const groups = new Map();
  (Array.isArray(questions) ? questions : []).forEach((q) => {
    if (!q || q.id == null) return;
    const slug = normalizeSubjectSlug(q.subject) || "other";
    if (!groups.has(slug)) groups.set(slug, []);
    groups.get(slug).push(q);
  });
  const slugs = [...groups.keys()].sort((a, b) => {
    const ia = CORE_SUBJECT_ORDER.indexOf(a);
    const ib = CORE_SUBJECT_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return slugs.map((slug) => {
    const list = groups
      .get(slug)
      .slice()
      .sort((a, b) => Number(a.questionNumber || 0) - Number(b.questionNumber || 0));
    let correct = 0;
    let answered = 0;
    const marks = list
      .map((q) => {
        const userRaw = answersMap[String(q.id)];
        if (!answerIsFilled(unwrapForcedIncorrectAnswer(userRaw))) return "-";
        answered += 1;
        if (isAnswerCorrect(q, userRaw)) {
          correct += 1;
          return "1";
        }
        return isAnswerPartiallyCorrect(q, userRaw) ? "p" : "0";
      })
      .join("");
    return {
      slug,
      name: slug === "other" ? "Інше" : subjectSlugToDisplay(slug),
      core: CORE_SUBJECT_ORDER.includes(slug),
      marks,
      numbers: list.map((q) => Number(q.questionNumber) || 0),
      correct,
      answered,
      total: list.length,
    };
  });
}

/** Бали активної сесії: блок 1 (укр. мова + математика), блок 2 (історія + предмет за вибором), разом. */
function buildLiveScores(scoring) {
  if (!scoring) return null;
  const scores = scoring.scores || {};
  const maxScores = scoring.maxScores || {};
  const block1Keys = ["ukr_language", "math"];
  const block2Keys = Object.keys(maxScores).filter((k) => !block1Keys.includes(k));
  return {
    block1: sumScoresForKeys(scores, block1Keys),
    block1Max: sumScoresForKeys(maxScores, block1Keys),
    block2: sumScoresForKeys(scores, block2Keys),
    block2Max: sumScoresForKeys(maxScores, block2Keys),
    total: Number(scoring.totalScore) || 0,
    totalMax: Number(scoring.maxScore) || 0,
  };
}

function pausedLeftSeconds(session) {
  if (!session.pausedAt) return null;
  const ms = sessionBlockDeadlineMs(session);
  return ms == null ? null : Math.max(0, Math.floor((ms - new Date(session.pausedAt).getTime()) / 1000));
}

function blockDeadlineIso(session) {
  const ms = sessionBlockDeadlineMs(session);
  return ms == null ? null : new Date(ms).toISOString();
}

/** GET /admin/active-sessions — активні сесії реальному часі */
exports.getAdminActiveSessions = async (req, res) => {
  try {
    // активні сесії показуємо всі — це те, що відбувається прямо зараз, незалежно від вибраного періоду
    const activeFilter = {
      status: "active",
      startedAt: { $gt: new Date(Date.now() - MAX_SESSION_HOURS * 3600 * 1000) },
    };
    // ?ids=a,b — точкове оновлення окремих рядків (після події прогресу)
    const ids = String(req.query.ids || "")
      .split(",")
      .map((x) => x.trim())
      .filter((x) => mongoose.isValidObjectId(x))
      .slice(0, 100);
    if (req.query.ids !== undefined) activeFilter._id = { $in: ids };
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 0, 0), 500);
    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);
    let activeQuery = Session.find(activeFilter)
      .select("userId status currentBlock inBreak startedAt block1EndsAt block2EndsAt pausedAt computerNumber answers questions.id questions.questionNumber questions.type questions.subject questions.questionText questions.question questions.correct questions.correctAnswer questions.task questions.scoring questions.maxPoints questions.points questions.weight")
      .populate("userId", "login surname name class electiveSubject")
      .sort({ startedAt: -1, _id: -1 })
      .allowDiskUse(true);

    if (skip) activeQuery = activeQuery.skip(skip);
    if (limit) activeQuery = activeQuery.limit(limit);
    const [sessions, activeTotal] = await Promise.all([
      activeQuery.lean(),
      limit ? Session.countDocuments(activeFilter) : Promise.resolve(null),
    ]);


    // бали «наживо» — тим самим підрахунком, що й у результатах
    const liveScoring = await Promise.all(
      sessions.map(async (s) => {
        try {
          return await scoreWholeTest(s, getSessionAnswersObject(s));
        } catch (err) {
          console.error("[getAdminActiveSessions] scoring failed", s?._id?.toString?.() || "unknown", err);
          return null;
        }
      })
    );

    const activeSessions = sessions
      .map((s, sIdx) => {
        try {
        const user = s.userId || {};
        const answersMap = getSessionAnswersObject(s);
        const questions = Array.isArray(s.questions) ? s.questions : [];

        // Показывать первый неотвеченный вопрос (как у ученика)
        const answeredQIds = Object.keys(answersMap);
        let currentQuestion = null;
        let currentQuestionId = null;
        const unansweredQ = questions.find((q) => !answeredQIds.includes(String(q.id)));
        if (unansweredQ) {
          currentQuestionId = unansweredQ.id;
        } else if (questions.length > 0) {
          currentQuestionId = questions[questions.length - 1].id;
        }
        currentQuestion = questions.find((q) => q.id === currentQuestionId);
        const answeredCount = answeredQIds.length;
        const totalQuestions = questions.length;
        const elapsedSeconds = getSessionElapsedSeconds(s);
        const timeRemainingSeconds = getSessionTimeRemainingSeconds(s);
        const isTimeExpired = isSessionTimeExpired(s);

        return {
          sessionId: s._id.toString(),
          userId: s.userId?._id?.toString() || String(s.userId),
          login: user.login || "—",
          computerNumber: s.computerNumber || "",
          fullName: `${user.surname || ""} ${user.name || ""}`.trim() || "—",
          className: user.class || "—",
          electiveSubject: user.electiveSubject || "—",
          status: s.status,
          currentBlock: Number(s.currentBlock) || 1,
          inBreak: !!s.inBreak,
          startedAt: toIsoString(s.startedAt),
          // кінець поточного етапу — для вкладки «Таймер» (serverNow — щоб не залежати від годинника адміна)
          blockEndsAt: blockDeadlineIso(s),
          serverNow: Date.now(),
          // на паузі відлік стоїть — віддаємо «заморожений» залишок
          paused: !!s.pausedAt,
          pausedLeftSeconds: pausedLeftSeconds(s),
          currentQuestionNumber: currentQuestion?.questionNumber || null,
          currentQuestionText: currentQuestion?.questionText || currentQuestion?.question || null,
          currentQuestionType: currentQuestion?.type || null,
          currentQuestionSubject: currentQuestion?.subject || null,
          answeredCount,
          totalQuestions,
          subjects: buildSubjectMarks(questions, answersMap).map((subj) => ({
            ...subj,
            score: scoreBySlug(liveScoring[sIdx]?.scores, subj.slug),
            maxScore: maxScoreBySlug(liveScoring[sIdx]?.maxScores, subj.slug),
          })),
          scores: buildLiveScores(liveScoring[sIdx]),
          progress: totalQuestions > 0 ? Math.round((answeredCount / totalQuestions) * 100) : 0,
          elapsedSeconds,
          timeRemainingSeconds,
          isTimeExpired,
          maxSessionHours: MAX_SESSION_HOURS,
          lastAnswerTime:
            answeredCount > 0
              ? Object.entries(s.answers || {}).reduce((latest, [_, v]) => {
                  // Assuming answers are timestamped; if not, this is approximate
                  return latest;
                }, null)
              : null,
        };
        } catch (err) {
          console.error(
            "[getAdminActiveSessions] Failed to build session row",
            s?._id?.toString?.() || "unknown",
            err
          );
          return null;
        }
      })
      .filter(Boolean)
      // Фільтрувати та сховати сессії які перевищили 6 годин
      .filter((session) => !session.isTimeExpired);

    res.json({
      success: true,
      sessions: activeSessions,
      count: activeTotal != null ? activeTotal : activeSessions.length,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[getAdminActiveSessions]", err);
    res.status(500).json({ success: false, sessions: [], count: 0 });
  }
};

/** POST /admin/active-sessions/:sessionId/finish — достроково завершити активну сесію */
exports.adminFinishActiveSession = async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }

    const session = await Session.findById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, message: "Сесію не знайдено" });
    }

    if (session.isFinished || session.status === "finished") {
      return res.json({ success: true, alreadyFinished: true, sessionId });
    }

    session.isFinished = true;
    session.status = "finished";
    session.finishedAt = new Date();
    session.inBreak = false;
    await session.save();
    require("../helpers/realtime").emitToStudents("session-closed", { sessionId });

    return res.json({ success: true, sessionId });
  } catch (err) {
    console.error("[adminFinishActiveSession]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/**
 * POST /admin/active-sessions/:sessionId/pause — body: { paused: true|false }
 * Пауза зупиняє відлік і збереження відповідей; після продовження кінець етапу зсувається на тривалість паузи.
 */
exports.adminPauseActiveSession = async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }
    const session = await Session.findById(sessionId)
      .select("status isFinished currentBlock inBreak startedAt block1EndsAt block2EndsAt pausedAt computerNumber")
      .lean();
    if (!session) return res.status(404).json({ success: false, message: "Сесію не знайдено" });
    if (session.isFinished || session.status === "finished") {
      return res.status(400).json({ success: false, message: "Сесію вже завершено" });
    }

    const paused = !(req.body && req.body.paused === false);
    const now = Date.now();
    const $set = {};
    if (paused && !session.pausedAt) {
      $set.pausedAt = new Date(now);
    } else if (!paused && session.pausedAt) {
      $set.pausedAt = null;
      // час на паузі учневі повертається: кінець поточного етапу зсувається на її тривалість
      const pausedMs = Math.max(0, now - new Date(session.pausedAt).getTime());
      const deadline = sessionBlockDeadlineMs(session);
      if (deadline != null) {
        $set[Number(session.currentBlock) === 2 ? "block2EndsAt" : "block1EndsAt"] = new Date(deadline + pausedMs);
      }
    }
    if (Object.keys($set).length) await Session.updateOne({ _id: sessionId }, { $set });

    const after = { ...session, ...$set };
    const deadline = sessionBlockDeadlineMs(after);
    const from = after.pausedAt ? new Date(after.pausedAt).getTime() : now;
    const timeLeftSeconds = deadline == null ? null : Math.max(0, Math.floor((deadline - from) / 1000));

    require("../helpers/realtime").emitToStudents("session-pause", { sessionId, paused, timeLeftSeconds });
    if (session.computerNumber) require("./computerController").emitComputerState(session.computerNumber);
    return res.json({ success: true, sessionId, paused, timeLeftSeconds });
  } catch (err) {
    console.error("[adminPauseActiveSession]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/**
 * POST /admin/active-sessions/:sessionId/unblock — зняти наслідки виходів з повноекранного режиму:
 * лічильник попереджень обнуляється; якщо тест уже анульовано — анулювання скасовується і сесія знову активна
 * (час, що минув від анулювання, учневі повертається).
 */
exports.adminUnblockSession = async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }
    const session = await Session.findById(sessionId)
      .select("userId status isFinished annulled finishedAt currentBlock inBreak startedAt block1EndsAt block2EndsAt pausedAt computerNumber")
      .lean();
    if (!session) return res.status(404).json({ success: false, message: "Сесію не знайдено" });

    const finished = session.isFinished || session.status === "finished";
    if (finished && !session.annulled) {
      return res.status(400).json({ success: false, message: "Сесію вже завершено — розблокувати можна лише анульований тест" });
    }

    const $set = { fullscreenExitCount: 0 };
    const restored = !!session.annulled;
    if (restored) {
      if (await Session.exists({ userId: session.userId, status: "active", _id: { $ne: session._id } })) {
        return res.status(409).json({ success: false, message: "Учень уже розпочав нову сесію — цю розблокувати не можна" });
      }
      const now = Date.now();
      const lostMs = session.finishedAt ? Math.max(0, now - new Date(session.finishedAt).getTime()) : 0;
      const deadline = sessionBlockDeadlineMs({ ...session, pausedAt: null });
      if (deadline != null && lostMs) {
        $set[Number(session.currentBlock) === 2 ? "block2EndsAt" : "block1EndsAt"] = new Date(deadline + lostMs);
      }
      Object.assign($set, {
        status: "active",
        isFinished: false,
        finishedAt: null,
        annulled: false,
        pausedAt: null,
        scores: null,
        maxScores: null,
        scoringBreakdown: null,
        adminReport: null,
        subjectResults: null,
      });
    }
    await Session.updateOne({ _id: sessionId }, { $set });

    require("../helpers/realtime").emitToStudents("session-unblock", { sessionId, restored });
    if (session.computerNumber) require("./computerController").emitComputerState(session.computerNumber);
    return res.json({ success: true, sessionId, restored });
  } catch (err) {
    console.error("[adminUnblockSession]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** GET /admin/results/:sessionId/details */
exports.getAdminResultDetails = async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }
    const session = await Session.findById(sessionId)
      .select("questions answers manualReview adminReport")
      .lean();
    if (!session) {
      return res.status(404).json({ success: false, message: "Сесію не знайдено" });
    }

    let answers = buildDetailedAnswersFromSession(session);
    if (answers.length === 0 && Array.isArray(session.adminReport?.answers)) {
      answers = session.adminReport.answers;
    }
    return res.json({ success: true, sessionId, answers });
  } catch (err) {
    console.error("[getAdminResultDetails]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** POST /admin/results/:sessionId/grade-question — body: { questionId, mark: auto|correct|incorrect } */
exports.postGradeQuestionForSession = async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    const questionId = String(req.body?.questionId || "").trim();
    const mark = String(req.body?.mark || "").trim().toLowerCase();
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }
    if (!questionId) {
      return res.status(400).json({ success: false, message: "Потрібен questionId" });
    }
    if (!["auto", "correct", "incorrect", "clear"].includes(mark)) {
      return res.status(400).json({ success: false, message: "mark має бути auto|correct|incorrect|clear" });
    }

    const session = await Session.findById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, message: "Сесію не знайдено" });
    }
    if (session.annulled) {
      return res.status(400).json({ success: false, message: "Сесію анульовано, перевірка недоступна." });
    }
    if (!(session.status === "finished" || session.isFinished)) {
      return res.status(400).json({ success: false, message: "Дозволено лише для завершених сесій." });
    }

    const questions = Array.isArray(session.questions) ? session.questions : [];
    const question = questions.find((q) => String(q?.id || "").trim() === questionId);
    if (!question) {
      return res.status(404).json({ success: false, message: "Питання не знайдено у цій сесії" });
    }

    const answersObj = getSessionAnswersObject(session);
    const currentRawAnswer = answersObj[questionId];
    let nextRawValue;
    if (mark === "clear") {
      nextRawValue = ""; // відповідь обнулено: питання вважається без відповіді
    } else if (mark === "incorrect") {
      nextRawValue = buildStoredIncorrectAnswerValue(currentRawAnswer);
    } else {
      const correctValue = getQuestionCorrectValue(question);
      if (!answerIsFilled(correctValue)) {
        return res.status(400).json({ success: false, message: "У питання немає правильного еталону." });
      }
      nextRawValue = correctValue;
    }

    const storedValue = answerToStoredString(nextRawValue);
    if (session.answers instanceof Map) {
      session.answers.set(questionId, storedValue);
    } else {
      session.set(`answers.${questionId}`, storedValue);
    }
    if (session.manualReview instanceof Map) {
      session.manualReview.set(questionId, "1");
    } else {
      session.set(`manualReview.${questionId}`, "1");
    }
    const updatedAnswersObj = {
      ...answersObj,
      [questionId]: parseStoredAnswer(storedValue),
    };
    await applyScoringToSession(session, updatedAnswersObj);
    await session.save();

    return res.json({
      success: true,
      sessionId,
      questionId,
      mark,
      answers: buildDetailedAnswersFromSession({
        questions,
        answers: updatedAnswersObj,
      }),
    });
  } catch (err) {
    console.error("[postGradeQuestionForSession]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** POST /admin/results/:sessionId/review-question — body: { questionId, reviewed } */
exports.postSetQuestionReviewForSession = async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    const questionId = String(req.body?.questionId || "").trim();
    const reviewed = !!req.body?.reviewed;
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }
    if (!questionId) {
      return res.status(400).json({ success: false, message: "Потрібен questionId" });
    }
    const session = await Session.findById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, message: "Сесію не знайдено" });
    }
    const questions = Array.isArray(session.questions) ? session.questions : [];
    const question = questions.find((q) => String(q?.id || "").trim() === questionId);
    if (!question) {
      return res.status(404).json({ success: false, message: "Питання не знайдено у цій сесії" });
    }
    if (session.manualReview instanceof Map) {
      session.manualReview.set(questionId, reviewed ? "1" : "0");
    } else {
      session.set(`manualReview.${questionId}`, reviewed ? "1" : "0");
    }
    // Keep totals in sync after each manual action so admin table updates immediately.
    const answersObj = getSessionAnswersObject(session);
    await applyScoringToSession(session, answersObj);
    await session.save();
    return res.json({
      success: true,
      sessionId,
      questionId,
      reviewed,
      answers: buildDetailedAnswersFromSession(session),
    });
  } catch (err) {
    console.error("[postSetQuestionReviewForSession]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** POST /admin/results/:sessionId/grade-question-pair — body: { questionId, pairKey, mark: correct|incorrect } */
exports.postGradeQuestionPairForSession = async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    const questionId = String(req.body?.questionId || "").trim();
    const pairKey = String(req.body?.pairKey || "").trim();
    const mark = String(req.body?.mark || "").trim().toLowerCase();
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }
    if (!questionId || !pairKey) {
      return res.status(400).json({ success: false, message: "Потрібні questionId і pairKey" });
    }
    if (!["correct", "incorrect"].includes(mark)) {
      return res.status(400).json({ success: false, message: "mark має бути correct|incorrect" });
    }

    const session = await Session.findById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, message: "Сесію не знайдено" });
    }
    if (session.annulled) {
      return res.status(400).json({ success: false, message: "Сесію анульовано, перевірка недоступна." });
    }
    if (!(session.status === "finished" || session.isFinished)) {
      return res.status(400).json({ success: false, message: "Дозволено лише для завершених сесій." });
    }

    const questions = Array.isArray(session.questions) ? session.questions : [];
    const question = questions.find((q) => String(q?.id || "").trim() === questionId);
    if (!question) {
      return res.status(404).json({ success: false, message: "Питання не знайдено у цій сесії" });
    }
    const correctValue = getQuestionCorrectValue(question);
    if (!correctValue || typeof correctValue !== "object" || Array.isArray(correctValue)) {
      return res.status(400).json({ success: false, message: "Питання не підтримує перевірку по елементах." });
    }
    if (!(pairKey in correctValue)) {
      return res.status(404).json({ success: false, message: "Елемент pairKey не знайдено в еталоні питання." });
    }

    const answersObj = getSessionAnswersObject(session);
    const current = answersObj[questionId];
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return res.status(400).json({ success: false, message: "У відповіді учня немає структури для pair-редагування." });
    }
    const nextPairValue =
      mark === "correct"
        ? correctValue[pairKey]
        : buildStoredIncorrectPairValue(current[pairKey]);
    const nextAnswerObj = {
      ...current,
      [pairKey]: nextPairValue,
    };
    const storedValue = answerToStoredString(nextAnswerObj);
    if (session.answers instanceof Map) {
      session.answers.set(questionId, storedValue);
    } else {
      session.set(`answers.${questionId}`, storedValue);
    }
    if (session.manualReview instanceof Map) {
      session.manualReview.set(questionId, "1");
    } else {
      session.set(`manualReview.${questionId}`, "1");
    }

    const updatedAnswersObj = {
      ...answersObj,
      [questionId]: nextAnswerObj,
    };
    await applyScoringToSession(session, updatedAnswersObj);
    await session.save();

    return res.json({
      success: true,
      sessionId,
      questionId,
      pairKey,
      mark,
      answers: buildDetailedAnswersFromSession({
        questions,
        answers: updatedAnswersObj,
        manualReview: session.manualReview,
      }),
    });
  } catch (err) {
    console.error("[postGradeQuestionPairForSession]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** DELETE /admin/results/:sessionId */
exports.deleteAdminResult = async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId || "").trim();
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }
    const deleted = await Session.findByIdAndDelete(sessionId).lean();
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Сесію не знайдено" });
    }
    return res.json({ success: true, sessionId });
  } catch (err) {
    console.error("[deleteAdminResult]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** POST /admin/results/mark-question-correct — body: { questionId } */
exports.postMarkQuestionCorrectForAll = async (req, res) => {
  try {
    const questionId = String(req.body?.questionId || "").trim();
    if (!questionId) {
      return res.status(400).json({ success: false, message: "Потрібен questionId" });
    }

    const sessions = await Session.find({
      ...scopeByPeriod(req),
      annulled: { $ne: true },
      $or: [{ status: "finished" }, { isFinished: true }],
    });

    if (!sessions.length) {
      return res.json({ success: true, questionId, affected: 0, changed: 0 });
    }

    let changed = 0;
    let affected = 0;
    for (const session of sessions) {
      const questions = Array.isArray(session.questions) ? session.questions : [];
      const question = questions.find((q) => String(q?.id || "").trim() === questionId);
      if (!question) continue;
      affected += 1;
      const correctValue = getQuestionCorrectValue(question);
      if (!answerIsFilled(correctValue)) continue;

      const answersObj = getSessionAnswersObject(session);
      const currentUserAnswer = answersObj[questionId];
      const stored = answerToStoredString(correctValue);
      const previousStored = answerToStoredString(currentUserAnswer);

      if (session.answers instanceof Map) {
        session.answers.set(questionId, stored);
      } else {
        session.set(`answers.${questionId}`, stored);
      }

      const updatedAnswersObj = {
        ...answersObj,
        [questionId]: parseStoredAnswer(stored),
      };
      await applyScoringToSession(session, updatedAnswersObj);
      await session.save();
      if (String(previousStored) !== String(stored)) changed += 1;
    }

    return res.json({
      success: true,
      questionId,
      affected,
      changed,
    });
  } catch (err) {
    console.error("[postMarkQuestionCorrectForAll]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** POST /admin/results/recalculate-finished — масовий перерахунок завершених сесій */
exports.postRecalculateFinishedResults = async (req, res) => {
  try {
    const sessions = await Session.find({
      ...scopeByPeriod(req),
      $or: [{ status: "finished" }, { isFinished: true }],
      annulled: { $ne: true },
    });
    if (!sessions.length) {
      return res.json({ success: true, total: 0, updated: 0 });
    }

    let updated = 0;
    for (const session of sessions) {
      const answersObj = getSessionAnswersObject(session);
      await applyScoringToSession(session, answersObj);
      await session.save();
      updated += 1;
    }

    return res.json({ success: true, total: sessions.length, updated });
  } catch (err) {
    console.error("[postRecalculateFinishedResults]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** POST /admin/students/import — body: { students: [{ fullName, className, electiveSubject, login?, password? }] } */
exports.postImportStudents = async (req, res) => {
  try {
    const list = req.body && Array.isArray(req.body.students) ? req.body.students : null;
    const importPeriodId = periodFromReq(req) || (await getCurrentPeriodId());
    if (!list || list.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Очікується JSON: { students: [...] }",
      });
    }

    const created = [];
    let seq = (await User.countDocuments()) + 1;

    for (const row of list) {
      const fullName = String(row.fullName || "").trim();
      const className = String(row.className || row.class || "").trim();
      const elecRaw = row.electiveSubject;
      const electiveSlug = normalizeSubjectSlug(elecRaw);

      if (!fullName || !className) {
        created.push({
          error: "Пропуск: потрібні fullName та className",
          fullName,
        });
        continue;
      }
      if (!electiveSlug || !ALLOWED_ELECTIVE_SLUGS.has(electiveSlug)) {
        created.push({
          error: `Невідомий предмет за вибором: ${elecRaw}`,
          fullName,
        });
        continue;
      }

      const { surname, name } = splitFullName(fullName);
      let login = row.login != null ? String(row.login).trim().toLowerCase() : "";
      let password = row.password != null ? String(row.password) : "";

      if (!login) {
        let candidate;
        do {
          candidate = `u${String(seq).padStart(5, "0")}`;
          seq += 1;
        } while (await User.findOne({ login: candidate }).lean());
        login = candidate;
      } else if (await User.findOne({ login }).lean()) {
        created.push({ error: `Логін зайнято: ${login}`, fullName });
        continue;
      }

      if (!password) {
        password = generatePassword(10);
      }

      await User.create({
        periodId: importPeriodId,
        name: name || "—",
        surname: surname || "—",
        class: className,
        login,
        password,
        electiveSubject: electiveSlug,
        isActive: true,
      });

      created.push({
        fullName,
        className,
        electiveSubject: electiveSlug,
        login,
        password,
      });
    }

    res.json({ success: true, created });
  } catch (err) {
    console.error("[postImportStudents]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

const STUDENT_FILTER = {
  isActive: { $ne: false },
  $or: [{ role: { $exists: false } }, { role: "student" }],
};
const STUDENT_LOGIN_RE = /^[a-z0-9._-]{2,40}$/;

function studentRow(u) {
  return {
    id: String(u._id),
    periodId: u.periodId ? String(u.periodId) : "",
    fullName: `${String(u.surname || "").trim()} ${String(u.name || "").trim()}`.trim() || "—",
    className: u.class || "—",
    electiveSubject: u.electiveSubject ? subjectSlugToDisplay(u.electiveSubject) : "—",
    electiveSlug: u.electiveSubject ? normalizeSubjectSlug(u.electiveSubject) : "",
    login: u.login || "—",
    password: u.password || "—",
    createdAt: u.createdAt || null,
  };
}

/**
 * Перевіряє поля форми учня. Повертає { error } або { fields }.
 * login/password можуть бути порожні (тоді вирішує викликач: згенерувати або лишити як є).
 */
function parseStudentInput(body) {
  const b = body || {};
  const fullName = String(b.fullName || "").trim().replace(/\s+/g, " ").slice(0, 120);
  const className = String(b.className || "").trim().slice(0, 20);
  const electiveSlug = normalizeSubjectSlug(b.electiveSubject);
  const login = String(b.login || "").trim().toLowerCase();
  const password = String(b.password ?? "");

  if (!fullName) return { error: "Вкажіть прізвище та ім'я" };
  if (!className) return { error: "Вкажіть клас" };
  if (!electiveSlug || !ALLOWED_ELECTIVE_SLUGS.has(electiveSlug)) return { error: "Оберіть предмет за вибором" };
  if (password && (password !== password.trim() || password.length < 4 || password.length > 64)) {
    return { error: "Пароль: від 4 до 64 символів, без пробілів на початку і в кінці" };
  }
  const { surname, name } = splitFullName(fullName);
  return { fields: { surname: surname || "—", name: name || "—", className, electiveSlug, login, password } };
}

function checkStudentLoginFormat(login) {
  if (login === "admin") return "Логін admin зарезервовано";
  if (!STUDENT_LOGIN_RE.test(login)) {
    return "Логін: від 2 до 40 символів — латинські літери, цифри, крапка, дефіс або підкреслення";
  }
  return "";
}

/** Наступний вільний логін виду u00001. */
async function nextFreeStudentLogin() {
  let seq = (await User.countDocuments()) + 1;
  for (;;) {
    const candidate = `u${String(seq).padStart(5, "0")}`;
    seq += 1;
    if (!(await User.exists({ login: candidate }))) return candidate;
  }
}

/** POST /admin/students — body: { fullName, className, electiveSubject, login?, password? } */
exports.createStudent = async (req, res) => {
  try {
    const parsed = parseStudentInput(req.body);
    if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
    const f = parsed.fields;

    let login = f.login;
    if (login) {
      const bad = checkStudentLoginFormat(login);
      if (bad) return res.status(400).json({ success: false, message: bad });
      if (await User.exists({ login })) {
        return res.status(409).json({ success: false, message: `Логін «${login}» уже зайнято (можливо, видаленим акаунтом)` });
      }
    } else {
      login = await nextFreeStudentLogin();
    }

    const user = await User.create({
      periodId: periodFromReq(req) || (await getCurrentPeriodId()),
      name: f.name,
      surname: f.surname,
      class: f.className,
      login,
      password: f.password || generatePassword(10),
      electiveSubject: f.electiveSlug,
      isActive: true,
    });
    res.json({ success: true, student: studentRow(user) });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ success: false, message: "Такий логін уже зайнято" });
    }
    console.error("[createStudent]", err);
    res.status(500).json({ success: false, message: "Не вдалося створити обліковий запис" });
  }
};

/** POST /admin/students/:id — body: { fullName, className, electiveSubject, login, password } (порожні login/password не змінюються) */
exports.updateStudent = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    const user = await User.findOne({ _id: id, ...STUDENT_FILTER });
    if (!user) return res.status(404).json({ success: false, message: "Обліковий запис не знайдено" });

    const parsed = parseStudentInput(req.body);
    if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
    const f = parsed.fields;

    if (f.login && f.login !== user.login) {
      const bad = checkStudentLoginFormat(f.login);
      if (bad) return res.status(400).json({ success: false, message: bad });
      if (await User.exists({ login: f.login, _id: { $ne: user._id } })) {
        return res.status(409).json({ success: false, message: `Логін «${f.login}» уже зайнято (можливо, видаленим акаунтом)` });
      }
      user.login = f.login;
    }
    user.surname = f.surname;
    user.name = f.name;
    user.class = f.className;
    user.electiveSubject = f.electiveSlug;
    if (f.password) user.password = f.password;
    await user.save();
    res.json({ success: true, student: studentRow(user) });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ success: false, message: "Такий логін уже зайнято" });
    }
    console.error("[updateStudent]", err);
    res.status(500).json({ success: false, message: "Не вдалося зберегти зміни" });
  }
};

/**
 * DELETE /admin/students/:id — як і масове видалення: акаунт деактивується і зникає зі списку,
 * результати тестів зберігаються.
 */
exports.deleteStudent = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    const r = await User.updateOne({ _id: id, ...STUDENT_FILTER }, { $set: { isActive: false } });
    if (!r.matchedCount) return res.status(404).json({ success: false, message: "Обліковий запис не знайдено" });
    res.json({ success: true });
  } catch (err) {
    console.error("[deleteStudent]", err);
    res.status(500).json({ success: false, message: "Не вдалося видалити обліковий запис" });
  }
};

// ===== Облікові записи адміністраторів та їхні ролі =====
const adminAuth = require("../helpers/adminAuth");
const ADMIN_FILTER = { role: { $in: adminAuth.STAFF_ROLES }, isActive: { $ne: false } };
const ADMIN_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADMIN_PASSWORD_MIN = 8;

/** Захищений запис (OWNER_EMAIL) змінює лише він сам; e-mail і роль у нього незмінні, видалити його не можна. */
function adminRow(u, req) {
  const role = adminAuth.normalizeRole(u.role);
  const isProtected = adminAuth.isOwnerLogin(u.login);
  const isSelf = !!(req && req.staff && req.staff.id === String(u._id));
  return {
    id: String(u._id),
    email: u.login,
    name: u.name || "",
    role,
    roleLabel: adminAuth.ROLES[role] ? adminAuth.ROLES[role].label : role,
    canEdit: !isProtected || isSelf,
    canDelete: !isProtected && !isSelf,
    identityLocked: isProtected,
    createdAt: toIsoString(u.createdAt),
  };
}

function parseAdminInput(body, { passwordRequired }) {
  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password ?? "");
  const name = String(body?.name || "").trim().slice(0, 80);
  const role = adminAuth.normalizeRole(body?.role);
  if (!email) return { error: "Вкажіть e-mail" };
  if (email.length > 120 || !ADMIN_EMAIL_RE.test(email)) return { error: "Некоректний e-mail" };
  if (passwordRequired && !password) return { error: "Вкажіть пароль" };
  if (password && password.length < ADMIN_PASSWORD_MIN) {
    return { error: `Пароль має містити щонайменше ${ADMIN_PASSWORD_MIN} символів` };
  }
  if (role && !adminAuth.isStaffRole(role)) return { error: "Невідома роль" };
  return { fields: { email, password, name, role } };
}

// Маршрути нижче потребують права "admins" (див. helpers/adminAuth.js).
const OWNER_LOCKED_MSG = "E-mail і роль цього облікового запису змінити не можна";
const OWNER_FOREIGN_MSG = "Цей обліковий запис може змінювати лише його власник";

/** GET /admin/admins — список адміністраторів (без паролів) */
exports.getAdminAccounts = async (req, res) => {
  try {
    const users = await User.find(ADMIN_FILTER).select("login name role createdAt").sort({ createdAt: 1, _id: 1 }).lean();
    res.json({ success: true, admins: users.map((u) => adminRow(u, req)) });
  } catch (err) {
    console.error("[getAdminAccounts]", err);
    res.status(500).json({ success: false, admins: [], message: "Не вдалося отримати список адміністраторів" });
  }
};

/** POST /admin/admins — body: { email, password, name?, role? } (роль за замовчуванням — admin) */
exports.createAdminAccount = async (req, res) => {
  try {
    const parsed = parseAdminInput(req.body, { passwordRequired: true });
    if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
    const f = parsed.fields;
    const role = f.role || "admin";
    if (await User.exists({ login: f.email })) {
      return res.status(409).json({ success: false, message: `E-mail «${f.email}» уже використовується` });
    }
    const user = await User.create({
      name: f.name || "Адміністратор",
      login: f.email,
      password: f.password,
      role,
      isActive: true,
    });
    res.json({ success: true, admin: adminRow(user, req) });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ success: false, message: "Такий e-mail уже використовується" });
    }
    console.error("[createAdminAccount]", err);
    res.status(500).json({ success: false, message: "Не вдалося створити адміністратора" });
  }
};

/** POST /admin/admins/:id — body: { email, password?, name?, role? } (порожні пароль і роль не змінюються) */
exports.updateAdminAccount = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    const user = await User.findOne({ _id: id, ...ADMIN_FILTER });
    if (!user) return res.status(404).json({ success: false, message: "Адміністратора не знайдено" });
    const parsed = parseAdminInput(req.body, { passwordRequired: false });
    if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
    const f = parsed.fields;
    const currentRole = adminAuth.normalizeRole(user.role);
    const roleChanges = !!f.role && f.role !== currentRole;
    if (adminAuth.isOwnerLogin(user.login)) {
      if (req.staff.id !== String(user._id)) {
        return res.status(403).json({ success: false, message: OWNER_FOREIGN_MSG });
      }
      if (roleChanges || f.email !== user.login) {
        return res.status(400).json({ success: false, message: OWNER_LOCKED_MSG });
      }
    }
    if (roleChanges) user.role = f.role;
    if (f.email !== user.login) {
      if (await User.exists({ login: f.email, _id: { $ne: user._id } })) {
        return res.status(409).json({ success: false, message: `E-mail «${f.email}» уже використовується` });
      }
      user.login = f.email;
    }
    user.name = f.name || "Адміністратор";
    if (f.password) user.password = f.password;
    await user.save();
    adminAuth.forgetStaff(user._id);
    res.json({ success: true, admin: adminRow(user, req) });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ success: false, message: "Такий e-mail уже використовується" });
    }
    console.error("[updateAdminAccount]", err);
    res.status(500).json({ success: false, message: "Не вдалося зберегти зміни" });
  }
};

/** DELETE /admin/admins/:id — обліковий запис видаляється повністю (e-mail звільняється) */
exports.deleteAdminAccount = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    const user = await User.findOne({ _id: id, ...ADMIN_FILTER }).select("login").lean();
    if (!user) return res.status(404).json({ success: false, message: "Адміністратора не знайдено" });
    if (id === req.staff.id) {
      return res.status(400).json({ success: false, message: "Не можна видалити акаунт, під яким ви увійшли" });
    }
    if (adminAuth.isOwnerLogin(user.login)) {
      return res.status(403).json({ success: false, message: "Цей обліковий запис видалити не можна" });
    }
    await User.deleteOne({ _id: id });
    adminAuth.forgetStaff(id);
    res.json({ success: true });
  } catch (err) {
    console.error("[deleteAdminAccount]", err);
    res.status(500).json({ success: false, message: "Не вдалося видалити адміністратора" });
  }
};

/** GET /admin/students — список створених учнів (логін/пароль для адмінки) */
exports.getAdminStudents = async (req, res) => {
  try {
    const filter = {
      isActive: { $ne: false },
      $or: [{ role: { $exists: false } }, { role: "student" }],
    };
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 0, 0), 2000);
    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);
    const studentsPeriod = periodFromReq(req);
    if (studentsPeriod) filter.periodId = studentsPeriod;
    const q = String(req.query.q || "").trim().slice(0, 100);
    if (q) filter.$and = [userSearchFilter(q)];
    let query = User.find(filter)
      .select("name surname class electiveSubject login password createdAt periodId")
      .sort({ createdAt: -1, _id: -1 });
    if (skip) query = query.skip(skip);
    if (limit) query = query.limit(limit);
    const [users, total] = await Promise.all([
      query.lean(),
      limit ? User.countDocuments(filter) : Promise.resolve(null),
    ]);

    const rows = users.map(studentRow);

    res.json({ success: true, students: rows, total: total != null ? total : rows.length });
  } catch (err) {
    console.error("[getAdminStudents]", err);
    res.status(500).json({ success: false, students: [] });
  }
};

/** POST /admin/export/student-cards.pdf — body: { ids?: string[], q?: string, siteUrl?: string } */
exports.exportStudentCardsPdf = async (req, res) => {
  try {
    const filter = {
      ...STUDENT_FILTER,
      ...scopeByPeriod(req),
    };
    const rawIds = req.body && Array.isArray(req.body.ids) ? req.body.ids : [];
    const ids = rawIds.filter((id) => mongoose.isValidObjectId(id)).slice(0, 5000);
    if (rawIds.length && !ids.length) {
      return res.status(400).json({ success: false, message: "Некоректний список учнів" });
    }
    if (ids.length) {
      filter._id = { $in: ids };
    } else {
      const q = String((req.body && req.body.q) || "").trim().slice(0, 100);
      if (q) filter.$and = [userSearchFilter(q)];
    }

    const users = await User.find(filter)
      .select("name surname class login password")
      .sort({ class: 1, surname: 1, name: 1, login: 1 })
      .limit(5000)
      .lean();
    if (!users.length) {
      return res.status(404).json({ success: false, message: "Немає учнів для карток" });
    }

    const buffer = await buildStudentCardsPdf(users.map(studentRow), resolveSiteUrl(req, req.body && req.body.siteUrl));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'inline; filename="kartky-uchniv.pdf"');
    res.send(buffer);
  } catch (err) {
    console.error("[exportStudentCardsPdf]", err);
    res.status(500).json({ success: false, message: "Не вдалося створити PDF" });
  }
};

/** GET /admin/export/results.xlsx */
exports.exportResultsXlsx = async (req, res) => {
  try {
    // Лише легкі поля (без questions/answers): повні документи сесій надто важкі для експорту всіх результатів.
    const sessions = await Session.aggregate([
      {
        $match: {
          ...scopeByPeriod(req),
          status: "finished",
          $or: [{ adminReport: { $ne: null } }, { subjectResults: { $ne: null } }],
        },
      },
      { $sort: { finishedAt: -1, _id: -1 } },
      { $addFields: { questionsCount: { $size: { $ifNull: ["$questions", []] } } } },
      {
        $project: {
          userId: 1, periodId: 1, variant: 1, annulled: 1, status: 1, startedAt: 1, finishedAt: 1,
          scores: 1, maxScores: 1, manualReview: 1, questionsCount: 1,
          "scoringBreakdown.totalScore": 1, "scoringBreakdown.maxScore": 1,
          "adminReport.userId": 1, "adminReport.surname": 1, "adminReport.name": 1, "adminReport.class": 1,
          "adminReport.sessionId": 1, "adminReport.finishedAt": 1,
        },
      },
    ]).allowDiskUse(true);

    const [usersById, periods] = await Promise.all([
      loadUsersMap(sessions),
      Period.find().sort({ year: -1, createdAt: -1 }).lean(),
    ]);

    // Рядки будуємо порціями: старі сесії без збережених балів перераховуються окремим запитом до БД.
    const rows = [];
    const CHUNK = 50;
    for (let i = 0; i < sessions.length; i += CHUNK) {
      const part = await Promise.all(
        sessions.slice(i, i + CHUNK).map(async (s) => {
          try {
            return await buildAdminRowFromSession(s, { usersById, omitAnswers: true, light: true });
          } catch (err) {
            console.error("[exportResultsXlsx] row failed", String(s?._id), err);
            return null;
          }
        })
      );
      part.forEach((r) => r && rows.push(r));
    }

    const HEADERS = [
      "ПІБ", "Клас", "Логін", "Варіант", "Предмет за вибором", "Українська мова", "Математика",
      "Історія України", "За вибором (бали)", "Усього", "Завершено", "Статус",
    ];
    const toExportRow = (r) => ({
      "ПІБ": r.fullName,
      "Клас": r.className,
      "Логін": r.login,
      "Варіант": r.variant,
      "Предмет за вибором": r.electiveSubject,
      "Українська мова": r.ukrScore,
      "Математика": r.mathScore,
      "Історія України": r.historyScore,
      "За вибором (бали)": r.electiveScore,
      "Усього": r.totalScore,
      "Завершено": formatDateUk(r.finishedAt),
      "Статус": r.status,
    });

    // Окремий аркуш на кожну сесію (період), у порядку списку періодів.
    const rowsByPeriod = new Map();
    rows.forEach((r) => {
      const key = r.periodId || "";
      if (!rowsByPeriod.has(key)) rowsByPeriod.set(key, []);
      rowsByPeriod.get(key).push(toExportRow(r));
    });

    const wb = XLSX.utils.book_new();
    const usedNames = new Set();
    const sheetName = (raw) => {
      // Excel: до 31 символу, без \ / ? * [ ] :
      const base = String(raw || "").replace(/[\\/?*[\]:]/g, "-").replace(/^'+|'+$/g, "").trim() || "Результати";
      let name = base.slice(0, 31);
      for (let n = 2; usedNames.has(name.toLowerCase()); n += 1) {
        const suffix = ` (${n})`;
        name = base.slice(0, 31 - suffix.length) + suffix;
      }
      usedNames.add(name.toLowerCase());
      return name;
    };
    const appendSheet = (title, list) => {
      const ws = XLSX.utils.json_to_sheet(list, { header: HEADERS });
      ws["!cols"] = [{ wch: 32 }, { wch: 8 }, { wch: 16 }, { wch: 8 }, { wch: 22 }, { wch: 16 }, { wch: 12 }, { wch: 16 }, { wch: 18 }, { wch: 8 }, { wch: 20 }, { wch: 22 }];
      XLSX.utils.book_append_sheet(wb, ws, sheetName(title));
    };

    periods.forEach((p) => {
      const list = rowsByPeriod.get(String(p._id));
      if (!list) return;
      appendSheet(`${p.year} ${p.name}`, list);
      rowsByPeriod.delete(String(p._id));
    });
    // Сесії без періоду або з видаленим періодом
    const orphanRows = [...rowsByPeriod.values()].flat();
    if (orphanRows.length) appendSheet("Без сесії", orphanRows);
    if (!wb.SheetNames.length) appendSheet("Результати", []);

    const buffer = XLSX.write(wb, { bookType: "xlsx", type: "buffer", compression: true });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", 'attachment; filename="nmt-results.xlsx"');
    res.send(buffer);
  } catch (err) {
    console.error("[exportResultsXlsx]", err);
    res.status(500).json({ success: false });
  }
};

/** GET /admin/export/answers.xlsx */
exports.exportAnswersXlsx = async (req, res) => {
  try {
    const sessions = await Session.find({
      ...scopeByPeriod(req),
      status: "finished",
      $or: [{ adminReport: { $ne: null } }, { subjectResults: { $ne: null } }],
    })
      .sort({ finishedAt: -1 })
      .lean();

    const userIds = [
      ...new Set(
        sessions
          .map((s) => (s.userId && s.userId.toString ? s.userId.toString() : String(s.userId || "")))
          .filter(Boolean)
      ),
    ];
    const users = await User.find({ _id: { $in: userIds } }).select("surname").lean();
    const surnameByUserId = new Map(users.map((u) => [String(u._id), String(u.surname || "").trim()]));

    const exportRows = [];
    for (const session of sessions) {
      const answersObj = getSessionAnswersObject(session);
      const detailedAnswers = buildDetailedAnswersFromSession(session);
      const liveScoring = await scoreWholeTest(session, answersObj);
      const byQuestion = Array.isArray(liveScoring?.scoringBreakdown?.byQuestion)
        ? liveScoring.scoringBreakdown.byQuestion
        : [];
      const pointsByQuestionId = new Map(
        byQuestion.map((item) => [String(item.questionId || ""), Number(item.points || 0)])
      );

      const userId =
        session.userId && session.userId.toString
          ? session.userId.toString()
          : String(session.userId || "");
      const surname = surnameByUserId.get(userId) || "—";
      const variant = normalizeVariantNumber(session.variant);

      detailedAnswers.forEach((answerRow) => {
        const questionId = String(answerRow.questionId || "");
        exportRows.push({
          "Прізвище": surname || "—",
          "Предмет": answerRow.subject || "—",
          "Варіант": variant,
          "Питання": answerRow.question || "—",
          "Відповідь учня": answerRow.userAnswer || "—",
          "Правильна відповідь": answerRow.correctAnswer || "—",
          "К-ть зарахованих балів": pointsByQuestionId.get(questionId) || 0,
        });
      });
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(exportRows);
    XLSX.utils.book_append_sheet(wb, ws, "Відповіді");
    const buffer = XLSX.write(wb, { bookType: "xlsx", type: "buffer" });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", 'attachment; filename="nmt-answers.xlsx"');
    res.send(buffer);
  } catch (err) {
    console.error("[exportAnswersXlsx]", err);
    res.status(500).json({ success: false });
  }
};

/** GET /admin/exam-settings — стан «тестування відкрито» */
exports.getExamSettings = async (req, res) => {
  try {
    let doc = await ExamSettings.findById("singleton").lean();
    if (!doc) {
      await ExamSettings.create({ _id: "singleton", testingOpen: false });
      doc = { testingOpen: false };
    }
    res.json({
      success: true,
      testingOpen: !!doc.testingOpen,
      reviewOpen: !!doc.reviewOpen,
      studentVariant: normalizeVariantNumber(doc.studentVariant),
      // коди етапів бачать лише ролі, що керують доступом учнів
      ...(adminAuth.hasPermission(req, "exam") ? await getAccessCodes() : {}),
    });
  } catch (err) {
    console.error("[getExamSettings]", err);
    res.status(500).json({ success: false, testingOpen: false });
  }
};

/**
 * Закриття тестування: усі активні сесії учнів завершуються (відповіді лишаються, результат рахується як завжди).
 * Службові акаунти (test тощо) не зачіпаються. Повертає кількість завершених сесій.
 */
async function finishStudentSessionsOnClose() {
  const { isServiceAccountUser } = require("../helpers/accountFlags");
  const active = await Session.find({ status: "active", isFinished: { $ne: true } })
    .select("userId")
    .populate("userId", "login role")
    .lean();
  const ids = active.filter((s) => !isServiceAccountUser(s.userId)).map((s) => s._id);
  if (!ids.length) return 0;
  await Session.updateMany(
    { _id: { $in: ids }, status: "active" },
    { $set: { status: "finished", isFinished: true, finishedAt: new Date(), inBreak: false, pausedAt: null } }
  );
  return ids.length;
}

/** POST /admin/exam-settings — body: { open?: boolean, variant?: number, review?: boolean } (змінюється лише передане) */
exports.postExamSettings = async (req, res) => {
  try {
    const body = req.body || {};
    const hasVariant = body.variant !== undefined && body.variant !== null;
    if (hasVariant && !adminAuth.hasPermission(req, "exam.config")) {
      return res.status(403).json({ success: false, code: "forbidden", message: "Ваша роль не може змінювати варіант для учнів" });
    }
    const hasReview = typeof body.review === "boolean";
    if (hasReview && !adminAuth.hasPermission(req, "exam.config")) {
      return res.status(403).json({ success: false, code: "forbidden", message: "Ваша роль не може керувати розбором помилок" });
    }
    if (hasReview && body.review && typeof body.open !== "boolean" && (await getTestingOpen())) {
      return res.status(400).json({ success: false, message: "Спершу закрийте тестування — розбір помилок працює лише після нього" });
    }
    const rt = require("../helpers/realtime");
    let finishedSessions = 0;
    if (hasVariant) {
      // дозволені вбудовані 1 і 2 або варіант, створений у «Створення тестів»
      const n = Number(body.variant);
      const known =
        isValidVariantNumber(n) &&
        (isBuiltinVariant(n) || (await require("../models/TestVariant").exists({ number: n })));
      if (!known) {
        return res.status(400).json({ success: false, message: "Такого варіанта не існує" });
      }
      if (!isBuiltinVariant(n)) {
        // без обов'язкових предметів тест не збереться (блок 1 і історія)
        const have = await require("../models/Question").distinct("subject", { variant: n, isActive: { $ne: false } });
        const missing = ["ukr_language", "math", "history"].filter((s) => !have.includes(s));
        if (missing.length) {
          return res.status(400).json({
            success: false,
            message: "Варіант не готовий: немає питань з обов'язкових предметів (" + missing.join(", ") + ")",
          });
        }
      }
    }
    // запит лише з варіантом або розбором не повинен закривати тестування
    if (typeof body.open === "boolean" || (!hasVariant && !hasReview)) {
      const open = !!body.open;
      const wasOpen = await getTestingOpen();
      await setTestingOpen(open);
      // тестування було відкрите й закривається — учнів «викидає»: їхні сесії завершуються
      if (wasOpen && !open) finishedSessions = await finishStudentSessionsOnClose();
      // сторінка входу миттєво показує/ховає банер «Тестування закрито», сторінка тесту — повертає на вхід
      // відкриття тестування вимикає розбір помилок: правильні відповіді не повинні бути доступні під час тесту
      if (open && (await getReviewOpen())) await setReviewOpen(false);
      rt.emitToStudents("exam-gate", { testingOpen: open, reviewOpen: !open && (await getReviewOpen()) });
    }
    if (hasReview && !(await getTestingOpen())) {
      await setReviewOpen(body.review);
      rt.emitToStudents("review-gate", { reviewOpen: !!body.review }); // сторінка входу показує / ховає форму розбору
    }
    if (hasVariant) await setStudentVariant(body.variant);
    res.json({
      success: true,
      testingOpen: await getTestingOpen(),
      reviewOpen: await getReviewOpen(),
      studentVariant: await getStudentVariant(),
      finishedSessions,
    });
  } catch (err) {
    console.error("[postExamSettings]", err);
    res.status(500).json({ success: false });
  }
};

/** POST /admin/exam-codes — body: { stage1Code?: string, stage2Code?: string } (змінюється лише передане) */
exports.postExamCodes = async (req, res) => {
  try {
    const body = req.body || {};
    const update = {};
    for (const key of ["stage1Code", "stage2Code"]) {
      if (body[key] === undefined || body[key] === null) continue;
      const code = String(body[key]).trim();
      if (!isValidAccessCode(code)) {
        return res.status(400).json({
          success: false,
          message: "Код має містити від 4 до 20 латинських літер або цифр, без пробілів",
        });
      }
      update[key] = code;
    }
    if (!Object.keys(update).length) {
      return res.status(400).json({ success: false, message: "Вкажіть хоча б один код" });
    }
    const merged = { ...(await getAccessCodes()), ...update };
    if (merged.stage1Code === merged.stage2Code) {
      return res.status(400).json({ success: false, message: "Коди першого і другого етапів мають відрізнятися" });
    }
    await setAccessCodes(update);
    res.json({ success: true, ...(await getAccessCodes()) });
  } catch (err) {
    console.error("[postExamCodes]", err);
    res.status(500).json({ success: false });
  }
};

/** GET /exam-status — публічно для форми входу */
exports.getExamStatusPublic = async (_req, res) => {
  try {
    const testingOpen = await getTestingOpen();
    // розбір помилок доступний лише поки тестування закрите
    res.json({ testingOpen, reviewOpen: !testingOpen && (await getReviewOpen()) });
  } catch (err) {
    console.error("[getExamStatusPublic]", err);
    res.status(500).json({ testingOpen: false });
  }
};

const TIMER_BLOCK_SECONDS = 120 * 60;
const TIMER_MAX_SECONDS = 12 * 3600;

/** Момент завершення поточного етапу сесії (мс) або null, якщо відлік зараз не йде (перерва, етап не розпочато). */
function sessionBlockDeadlineMs(session) {
  if (!session || session.inBreak) return null;
  const block = Number(session.currentBlock);
  if (block === 1) {
    if (session.block1EndsAt) return new Date(session.block1EndsAt).getTime();
    return session.startedAt ? new Date(session.startedAt).getTime() + TIMER_BLOCK_SECONDS * 1000 : null;
  }
  if (block === 2) return session.block2EndsAt ? new Date(session.block2EndsAt).getTime() : null;
  return null;
}

/**
 * POST /admin/set-timer — зміна часу активних сесій.
 * body: {
 *   mode: "set" (за замовчуванням) — встановити залишок seconds; "add" — додати seconds (від'ємне — забрати),
 *   seconds,
 *   sessionIds?: [...] — лише ці сесії; groupId? — лише комп'ютери групи; block?: 1|2 — лише сесії на цьому етапі
 * }
 * Без sessionIds/groupId/block — усі активні сесії.
 */
exports.adminSetTimer = async (req, res) => {
  try {
    const body = req.body || {};
    const mode = String(body.mode || "set") === "add" ? "add" : "set";
    const seconds = Math.round(Number(body.seconds));
    if (!Number.isFinite(seconds) || Math.abs(seconds) > TIMER_MAX_SECONDS || (mode === "set" && seconds < 0)) {
      return res.status(400).json({ success: false, message: "Некоректне значення часу" });
    }
    if (mode === "add" && seconds === 0) {
      return res.status(400).json({ success: false, message: "Вкажіть, скільки часу додати або забрати" });
    }

    const filter = { status: "active", isFinished: { $ne: true }, annulled: { $ne: true } };
    const groupId = String(body.groupId || "");
    if (groupId) {
      if (!mongoose.isValidObjectId(groupId)) {
        return res.status(400).json({ success: false, message: "Некоректна група" });
      }
      const numbers = await require("../models/Computer").find({ groupId }).distinct("number");
      filter.computerNumber = { $in: numbers };
    }
    const hasIds = Array.isArray(body.sessionIds);
    if (hasIds) {
      const ids = body.sessionIds.map((x) => String(x)).filter((x) => mongoose.isValidObjectId(x)).slice(0, 2000);
      if (!ids.length) return res.status(400).json({ success: false, message: "Не вибрано жодної сесії" });
      filter._id = { $in: ids };
    }
    const block = Number(body.block);
    const hasBlock = block === 1 || block === 2;
    if (hasBlock) filter.currentBlock = block;

    const sessions = await Session.find(filter).select("currentBlock inBreak startedAt block1EndsAt block2EndsAt pausedAt").lean();
    const now = Date.now();
    const timerUpdatedAt = new Date(now);
    const ops = [];
    const changedIds = [];
    let skipped = 0;
    for (const session of sessions) {
      const blockNo = Number(session.currentBlock);
      const field = blockNo === 1 ? "block1EndsAt" : blockNo === 2 ? "block2EndsAt" : "";
      // на паузі залишок рахується від моменту призупинення, а не від цієї миті
      const base = session.pausedAt ? new Date(session.pausedAt).getTime() : now;
      let endsAt;
      if (mode === "set") {
        endsAt = base + seconds * 1000;
      } else {
        // додаємо до поточного кінця етапу; якщо час уже вийшов — рахуємо від цієї миті
        const current = sessionBlockDeadlineMs(session);
        if (current == null) {
          skipped++;
          continue;
        }
        endsAt = seconds > 0 ? Math.max(base, current) + seconds * 1000 : Math.max(base, current + seconds * 1000);
      }
      const $set = { timerUpdatedAt };
      if (field) $set[field] = new Date(endsAt);
      ops.push({ updateOne: { filter: { _id: session._id }, update: { $set } } });
      changedIds.push(String(session._id));
    }
    if (ops.length) await Session.bulkWrite(ops, { ordered: false });

    // учні отримують новий час миттєво через WebSocket (канал exam-timer); без нього — під час чергової звірки
    const rt = require("../helpers/realtime");
    const stamp = { updatedAt: timerUpdatedAt.toISOString(), at: now };
    if (mode === "set" && !groupId && !hasIds && !hasBlock) {
      rt.emitToStudents("timer-set", { seconds, ...stamp });
    } else {
      // подія зі списком сесій (частинами, щоб не перевищити ліміт повідомлення)
      const event = mode === "set" ? "timer-set-ids" : "timer-shift";
      const payload = mode === "set" ? { seconds, ...stamp } : { delta: seconds, ...stamp };
      for (let i = 0; i < changedIds.length; i += 200) {
        rt.emitToStudents(event, { ...payload, sessionIds: changedIds.slice(i, i + 200) });
      }
    }
    res.json({ success: true, updated: changedIds.length, skipped });
  } catch (err) {
    console.error("[adminSetTimer]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** GET /admin/stats — швидкі лічильники для огляду (без підрахунку балів) */
exports.getAdminStats = async (req, res) => {
  try {
    // Готові числа з БД; перераховуються лише коли змінились дані (див. helpers/adminStats.js)
    const stats = await require("../helpers/adminStats").getStats(periodFromReq(req));
    res.json({ success: true, stats });
  } catch (err) {
    console.error("[getAdminStats]", err);
    res.status(500).json({ success: false });
  }
};

/** Умова за періодом із запиту (порожня, якщо період не вибрано / "all"). */
function scopeByPeriod(req) {
  const p = periodFromReq(req);
  return p ? { periodId: p } : {};
}

/** GET /admin/periods — навчальні роки/сесії з кількістю учнів і результатів */
exports.getPeriods = async (_req, res) => {
  try {
    await ensureDefaultPeriod();
    const [periods, userCounts, resultCounts] = await Promise.all([
      Period.find().sort({ year: -1, createdAt: -1 }).lean(),
      User.aggregate([
        { $match: { isActive: { $ne: false }, $or: [{ role: { $exists: false } }, { role: "student" }] } },
        { $group: { _id: "$periodId", n: { $sum: 1 } } },
      ]),
      Session.aggregate([
        { $match: { status: "finished" } },
        { $group: { _id: "$periodId", n: { $sum: 1 } } },
      ]),
    ]);
    const uMap = new Map(userCounts.map((x) => [String(x._id), x.n]));
    const rMap = new Map(resultCounts.map((x) => [String(x._id), x.n]));
    res.json({
      success: true,
      periods: periods.map((p) => ({
        id: String(p._id),
        year: p.year,
        name: p.name,
        isCurrent: !!p.isCurrent,
        students: uMap.get(String(p._id)) || 0,
        results: rMap.get(String(p._id)) || 0,
      })),
    });
  } catch (err) {
    console.error("[getPeriods]", err);
    res.status(500).json({ success: false, message: "Не вдалося отримати періоди" });
  }
};

/** POST /admin/periods — { year, name, makeCurrent } */
exports.createPeriod = async (req, res) => {
  try {
    const year = String((req.body && req.body.year) || "").trim().slice(0, 20);
    const name = String((req.body && req.body.name) || "").trim().slice(0, 80);
    if (!year || !name) {
      return res.status(400).json({ success: false, message: "Вкажіть навчальний рік і назву сесії." });
    }
    const exists = await Period.findOne({ year, name }).lean();
    if (exists) {
      return res.status(409).json({ success: false, message: "Такий період уже існує." });
    }
    const makeCurrent = !!(req.body && req.body.makeCurrent);
    if (makeCurrent) await Period.updateMany({}, { $set: { isCurrent: false } });
    const p = await Period.create({ year, name, isCurrent: makeCurrent });
    await require("../helpers/adminStats").bumpRev();
    res.json({ success: true, period: { id: String(p._id), year: p.year, name: p.name, isCurrent: p.isCurrent } });
  } catch (err) {
    console.error("[createPeriod]", err);
    res.status(500).json({ success: false, message: "Не вдалося створити період" });
  }
};

/** POST /admin/periods/:id/current — зробити період поточним */
exports.setCurrentPeriod = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "Некоректний id періоду" });
    }
    const p = await Period.findById(id);
    if (!p) return res.status(404).json({ success: false, message: "Період не знайдено" });
    await Period.updateMany({}, { $set: { isCurrent: false } });
    p.isCurrent = true;
    await p.save();
    await require("../helpers/adminStats").bumpRev();
    res.json({ success: true });
  } catch (err) {
    console.error("[setCurrentPeriod]", err);
    res.status(500).json({ success: false, message: "Не вдалося змінити поточний період" });
  }
};

/**
 * POST /admin/periods/split-by-date — одноразовий перенос поточних даних у навчальний рік із кількома сесіями.
 * body: { year, sessions: [{ name, date: "YYYY-MM-DD" }, { name, date }], noResultsUsersTo: 0|1, dryRun }
 *  - сесії (результати) розподіляються за датою старту: до середини між днями → 1-ша сесія, після → 2-га;
 *  - учень потрапляє в період своєї останньої сесії; без жодної сесії — у вказану (за замовчуванням 2-гу);
 *  - 2-га сесія стає поточною, порожній автоматично створений період видаляється.
 */
exports.splitPeriodsByDate = async (req, res) => {
  try {
    const body = req.body || {};
    const year = String(body.year || "").trim().slice(0, 20);
    const specs = Array.isArray(body.sessions) ? body.sessions.slice(0, 2) : [];
    if (!year || specs.length !== 2) {
      return res.status(400).json({ success: false, message: "Вкажіть навчальний рік і дві сесії (назва та дата)." });
    }
    const parsed = specs.map((s) => {
      const name = String(s && s.name || "").trim().slice(0, 80);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s && s.date || ""));
      if (!name || !m) return null;
      // Київський час: у квітні–травні UTC+3
      const dayStart = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00+03:00`);
      if (Number.isNaN(dayStart.getTime())) return null;
      return { name, dayStart, dayEnd: new Date(dayStart.getTime() + 24 * 3600 * 1000) };
    });
    if (parsed.some((p) => !p)) {
      return res.status(400).json({ success: false, message: "Некоректна назва або дата сесії." });
    }
    if (parsed[1].dayStart <= parsed[0].dayStart) {
      return res.status(400).json({ success: false, message: "Друга сесія має бути пізніше першої." });
    }
    const dryRun = body.dryRun !== false; // за замовчуванням — лише попередній перегляд
    const noResultsTo = Number(body.noResultsUsersTo) === 0 ? 0 : 1;
    const mid = new Date((parsed[0].dayEnd.getTime() + parsed[1].dayStart.getTime()) / 2);

    const onDay = (p) => ({ startedAt: { $gte: p.dayStart, $lt: p.dayEnd } });
    const [s1, s2, s1exact, s2exact, sTotal] = await Promise.all([
      Session.countDocuments({ startedAt: { $lt: mid } }),
      Session.countDocuments({ startedAt: { $gte: mid } }),
      Session.countDocuments(onDay(parsed[0])),
      Session.countDocuments(onDay(parsed[1])),
      Session.countDocuments({}),
    ]);

    // останній старт сесії кожного користувача
    const lastByUser = await Session.aggregate([
      { $group: { _id: "$userId", last: { $max: "$startedAt" }, first: { $min: "$startedAt" } } },
    ]);
    const u1 = [];
    const u2 = [];
    let both = 0;
    lastByUser.forEach((x) => {
      if (!x._id) return;
      (x.last < mid ? u1 : u2).push(x._id);
      if (x.first < mid && x.last >= mid) both += 1;
    });
    const withSessions = new Set(lastByUser.map((x) => String(x._id)));
    const usersTotal = await User.countDocuments({});
    const noSessions = usersTotal - u1.length - u2.length;

    const preview = {
      year,
      sessions: [
        { name: parsed[0].name, results: s1, onTheDay: s1exact, students: u1.length },
        { name: parsed[1].name, results: s2, onTheDay: s2exact, students: u2.length },
      ],
      outsideDays: sTotal - s1exact - s2exact,
      studentsInBoth: both,
      studentsWithoutResults: noSessions,
      studentsWithoutResultsTo: parsed[noResultsTo].name,
    };
    if (dryRun) return res.json({ success: true, dryRun: true, preview });

    // --- застосування ---
    const periods = [];
    for (const p of parsed) {
      let doc = await Period.findOne({ year, name: p.name });
      if (!doc) doc = await Period.create({ year, name: p.name, isCurrent: false });
      periods.push(doc);
    }
    const [p1, p2] = periods;

    await Session.updateMany({ startedAt: { $lt: mid } }, { $set: { periodId: p1._id } });
    await Session.updateMany({ startedAt: { $gte: mid } }, { $set: { periodId: p2._id } });

    const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
    for (const part of chunk(u1, 1000)) await User.updateMany({ _id: { $in: part } }, { $set: { periodId: p1._id } });
    for (const part of chunk(u2, 1000)) await User.updateMany({ _id: { $in: part } }, { $set: { periodId: p2._id } });
    const withIds = [...withSessions].filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(id));
    await User.updateMany(
      { _id: { $nin: withIds } },
      { $set: { periodId: periods[noResultsTo]._id } }
    );

    // 2-га сесія — поточна; зайві порожні періоди (наприклад, створений автоматично) прибираємо
    await Period.updateMany({}, { $set: { isCurrent: false } });
    await Period.updateOne({ _id: p2._id }, { $set: { isCurrent: true } });
    const keep = new Set([String(p1._id), String(p2._id)]);
    const others = await Period.find({ _id: { $nin: [p1._id, p2._id] } }).lean();
    const removed = [];
    for (const o of others) {
      const [uc, sc] = await Promise.all([
        User.countDocuments({ periodId: o._id }),
        Session.countDocuments({ periodId: o._id }),
      ]);
      if (uc === 0 && sc === 0 && !keep.has(String(o._id))) {
        await Period.deleteOne({ _id: o._id });
        removed.push(`${o.year} · ${o.name}`);
      }
    }
    return res.json({ success: true, dryRun: false, preview, removedEmptyPeriods: removed });
  } catch (err) {
    console.error("[splitPeriodsByDate]", err);
    res.status(500).json({ success: false, message: "Не вдалося виконати перенос" });
  }
};

/** POST /admin/periods/:id — перейменувати: { year, name } */
exports.updatePeriod = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "Некоректний id періоду" });
    }
    const year = String((req.body && req.body.year) || "").trim().slice(0, 20);
    const name = String((req.body && req.body.name) || "").trim().slice(0, 80);
    if (!year || !name) {
      return res.status(400).json({ success: false, message: "Вкажіть навчальний рік і назву сесії." });
    }
    const clash = await Period.findOne({ year, name, _id: { $ne: id } }).lean();
    if (clash) return res.status(409).json({ success: false, message: "Такий період уже існує." });
    const p = await Period.findByIdAndUpdate(id, { $set: { year, name } }, { new: true });
    await require("../helpers/adminStats").bumpRev();
    if (!p) return res.status(404).json({ success: false, message: "Період не знайдено" });
    res.json({ success: true });
  } catch (err) {
    console.error("[updatePeriod]", err);
    res.status(500).json({ success: false, message: "Не вдалося змінити період" });
  }
};

/** DELETE /admin/periods/:id?moveTo=<id> — видалити період; дані переносяться у moveTo (обов'язково, якщо вони є) */
exports.deletePeriod = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "Некоректний id періоду" });
    }
    const p = await Period.findById(id);
    if (!p) return res.status(404).json({ success: false, message: "Період не знайдено" });
    if ((await Period.countDocuments()) <= 1) {
      return res.status(400).json({ success: false, message: "Не можна видалити останній період." });
    }
    const [uc, sc] = await Promise.all([User.countDocuments({ periodId: p._id }), Session.countDocuments({ periodId: p._id })]);
    const moveTo = String(req.query.moveTo || "");
    if (uc + sc > 0) {
      if (!mongoose.isValidObjectId(moveTo) || moveTo === id || !(await Period.exists({ _id: moveTo }))) {
        return res.status(409).json({
          success: false,
          message: `У періоді є дані (учнів: ${uc}, результатів: ${sc}). Оберіть період, куди їх перенести.`,
        });
      }
      await Promise.all([
        User.updateMany({ periodId: p._id }, { $set: { periodId: moveTo } }),
        Session.updateMany({ periodId: p._id }, { $set: { periodId: moveTo } }),
      ]);
    }
    const wasCurrent = !!p.isCurrent;
    await Period.deleteOne({ _id: p._id });
    await require("../helpers/adminStats").bumpRev();
    if (wasCurrent) {
      const next = (mongoose.isValidObjectId(moveTo) && (await Period.findById(moveTo))) || (await Period.findOne().sort({ year: -1 }));
      if (next) await Period.updateOne({ _id: next._id }, { $set: { isCurrent: true } });
    }
    res.json({ success: true });
  } catch (err) {
    console.error("[deletePeriod]", err);
    res.status(500).json({ success: false, message: "Не вдалося видалити період" });
  }
};

/**
 * POST /admin/move — ручний перенос записів в інший період.
 * body: { type: "results" | "students", ids: [...], periodId, alsoRelated: boolean }
 *  results + alsoRelated  → разом з учнями цих результатів;
 *  students + alsoRelated → разом з усіма результатами цих учнів.
 */
exports.moveRecordsToPeriod = async (req, res) => {
  try {
    const body = req.body || {};
    const type = body.type === "students" ? "students" : "results";
    const ids = (Array.isArray(body.ids) ? body.ids : [])
      .map(String)
      .filter((x) => mongoose.isValidObjectId(x))
      .slice(0, 1000);
    const target = String(body.periodId || "");
    if (!ids.length) return res.status(400).json({ success: false, message: "Не вибрано жодного запису." });
    if (!mongoose.isValidObjectId(target) || !(await Period.exists({ _id: target }))) {
      return res.status(400).json({ success: false, message: "Оберіть період, куди перенести." });
    }
    const also = body.alsoRelated === true;
    let movedResults = 0;
    let movedStudents = 0;
    if (type === "results") {
      const r = await Session.updateMany({ _id: { $in: ids } }, { $set: { periodId: target } });
      movedResults = r.modifiedCount || 0;
      if (also) {
        const userIds = await Session.distinct("userId", { _id: { $in: ids } });
        const u = await User.updateMany({ _id: { $in: userIds } }, { $set: { periodId: target } });
        movedStudents = u.modifiedCount || 0;
      }
    } else {
      const u = await User.updateMany({ _id: { $in: ids } }, { $set: { periodId: target } });
      movedStudents = u.modifiedCount || 0;
      if (also) {
        const r = await Session.updateMany({ userId: { $in: ids } }, { $set: { periodId: target } });
        movedResults = r.modifiedCount || 0;
      }
    }
    res.json({ success: true, movedResults, movedStudents });
  } catch (err) {
    console.error("[moveRecordsToPeriod]", err);
    res.status(500).json({ success: false, message: "Не вдалося перенести записи" });
  }
};

function cleanIds(list, max = 1000) {
  return (Array.isArray(list) ? list : [])
    .map(String)
    .filter((x) => mongoose.isValidObjectId(x))
    .slice(0, max);
}

/** POST /admin/results/bulk-delete — body: { ids: [sessionId...] } */
exports.bulkDeleteResults = async (req, res) => {
  try {
    const ids = cleanIds(req.body && req.body.ids);
    if (!ids.length) return res.status(400).json({ success: false, message: "Не вибрано жодного запису." });
    const r = await Session.deleteMany({ _id: { $in: ids } });
    res.json({ success: true, deleted: r.deletedCount || 0 });
  } catch (err) {
    console.error("[bulkDeleteResults]", err);
    res.status(500).json({ success: false, message: "Не вдалося видалити записи" });
  }
};

/**
 * POST /admin/students/bulk-delete — body: { ids: [userId...] }
 * Облікові записи деактивуються (isActive=false) і зникають зі списку; результати тестів зберігаються.
 */
exports.bulkDeleteStudents = async (req, res) => {
  try {
    const ids = cleanIds(req.body && req.body.ids);
    if (!ids.length) return res.status(400).json({ success: false, message: "Не вибрано жодного запису." });
    const r = await User.updateMany({ _id: { $in: ids } }, { $set: { isActive: false } });
    res.json({ success: true, deleted: r.modifiedCount || 0 });
  } catch (err) {
    console.error("[bulkDeleteStudents]", err);
    res.status(500).json({ success: false, message: "Не вдалося видалити облікові записи" });
  }
};

/**
 * GET /admin/results-lite — увесь список результатів періоду «чистими числами» в компактному вигляді.
 * Кожен рядок — масив значень у порядку cols. Без питань і відповідей (вони завантажуються в попапі ученика).
 * Результат кешується (кеш Vercel + БД) і скидається при змінах даних.
 */
const LITE_COLS = [
  "sessionId", "periodId", "fullName", "className", "login", "variant", "electiveSubject",
  "ukrScore", "ukrMax", "mathScore", "mathMax", "historyScore", "historyMax", "electiveScore", "electiveMax",
  "totalScore", "totalMax", "reviewed", "reviewTotal", "finishedAt", "startedAt", "annulled", "status", "computerNumber",
];

exports.getAdminResultsLite = async (req, res) => {
  const t0 = Date.now();
  try {
    const periodId = periodFromReq(req);
    const filter = {
      status: "finished",
      $or: [{ adminReport: { $ne: null } }, { subjectResults: { $ne: null } }],
    };
    if (periodId) filter.periodId = periodId;

    const sessions = await Session.aggregate([
      { $match: filter },
      { $sort: { finishedAt: -1, _id: -1 } },
      { $limit: 20000 },
      { $addFields: { questionsCount: { $size: { $ifNull: ["$questions", []] } } } },
      {
        $project: {
          userId: 1, periodId: 1, variant: 1, annulled: 1, status: 1, startedAt: 1, finishedAt: 1, computerNumber: 1,
          scores: 1, maxScores: 1, manualReview: 1, questionsCount: 1,
          "scoringBreakdown.totalScore": 1, "scoringBreakdown.maxScore": 1,
          "adminReport.userId": 1, "adminReport.surname": 1, "adminReport.name": 1, "adminReport.class": 1,
          "adminReport.sessionId": 1,
        },
      },
    ]).allowDiskUse(true);

    const usersById = await loadUsersMap(sessions);
    const built = await Promise.all(
      sessions.map(async (s) => {
        try {
          // light: збережені бали; для анульованих/старих сесій без балів — повний перерахунок (рідко)
          return await buildAdminRowFromSession(s, { usersById, omitAnswers: true, light: true });
        } catch (err) {
          console.error("[getAdminResultsLite] row failed", String(s?._id), err);
          return null;
        }
      })
    );
    const ms = (v) => {
      const t = v ? new Date(v).getTime() : 0;
      return Number.isFinite(t) ? t : 0;
    };
    const rows = built.filter(Boolean).map((r) => [
      r.sessionId, r.periodId, r.fullName, r.className, r.login, r.variant, r.electiveSubject,
      r.ukrScore, r.ukrMaxScore, r.mathScore, r.mathMaxScore, r.historyScore, r.historyMaxScore,
      r.electiveScore, r.electiveMaxScore, r.totalScore, r.totalMaxScore,
      r.manualReviewedCount, r.manualReviewTotal, ms(r.finishedAt), ms(r.startedAt),
      /анульовано/i.test(String(r.status || "")) ? 1 : 0, r.status, r.computerNumber || "",
    ]);
    res.json({ success: true, cols: LITE_COLS, rows, total: rows.length, ms: Date.now() - t0 });
  } catch (err) {
    console.error("[getAdminResultsLite]", err);
    res.status(500).json({ success: false, message: "Не вдалося отримати результати" });
  }
};

/** GET /admin/realtime-config — публічні налаштування WebSocket-каналу (Pusher) для адмінки */
exports.getRealtimeConfig = (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, ...require("../helpers/realtime").getPublicConfig() });
};

/** GET /realtime-config — публічні налаштування каналу таймера для сторінки учня */
exports.getStudentRealtimeConfig = (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, ...require("../helpers/realtime").getStudentConfig() });
};
