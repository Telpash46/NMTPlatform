const mongoose = require("mongoose");
const { openAnswersEquivalent } = require("../helpers/openAnswerCompare");
const { buildTestQuestionsForUser, normalizeTestVariant } = require("../helpers/testBuilder");
const {
  getVariantMode,
  DEFAULT_TIMER_MINUTES,
  MAX_TIMER_MINUTES,
} = require("../helpers/variantMode");
const { getMergedQuestions } = require("../helpers/questionBankLoader");
const { normalizeSubjectSlug, subjectSlugToDisplay } = require("../helpers/subjectSlugs");
const { scoreWholeTest } = require("../services/scoringService");
const User = require("../models/User");
const Session = require("../models/Session");
const Subject = require("../models/Subject");
const { isServiceAccountUser } = require("../helpers/accountFlags");
const {
  getTestingOpen,
  getStudentVariant,
  getAccessCodes,
} = require("../helpers/examAccess");
const {
  historySingleChoiceEqual,
  historyMatchRecordsEqual,
  historySequenceEqual,
  historyMultiSelectEqual,
  normalizeHistoryString,
} = require("../helpers/historyAnswerNormalize");

const MAX_SESSION_HOURS = MAX_TIMER_MINUTES / 60;
const MAX_SESSION_MS = MAX_SESSION_HOURS * 60 * 60 * 1000;

/** Час етапу береться з налаштувань варіанта (знімок у сесії — durationMinutes). */
function sessionTimerSeconds(session) {
  const minutes = Number(session && session.durationMinutes);
  const safe =
    Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_TIMER_MINUTES
      ? minutes
      : DEFAULT_TIMER_MINUTES;
  return safe * 60;
}

function block1DeadlineMs(session) {
  if (session.block1EndsAt) return new Date(session.block1EndsAt).getTime();
  if (session.startedAt) return new Date(session.startedAt).getTime() + sessionTimerSeconds(session) * 1000;
  return Date.now();
}

function block2DeadlineMs(session) {
  if (!session.block2EndsAt) return 0;
  return new Date(session.block2EndsAt).getTime();
}

/** Таймер сесії для учня; на паузі залишок «заморожено» на момент призупинення. */
function buildTimerForSession(session, user) {
  return { ...buildTimerCore(session, user), paused: !!session.pausedAt };
}

function buildTimerCore(session, user) {
  if (isServiceAccountUser(user)) {
    return {
      timeLeftSeconds: sessionTimerSeconds(session),
      timerMode: "legacy",
      phase: "single",
      timerUpdatedAt: session.timerUpdatedAt ? new Date(session.timerUpdatedAt).toISOString() : null,
    };
  }

  const now = session.pausedAt ? new Date(session.pausedAt).getTime() : Date.now();

  if (session.inBreak) {
    return {
      timeLeftSeconds: 0,
      timerMode: "student",
      phase: "break",
      timerUpdatedAt: session.timerUpdatedAt ? new Date(session.timerUpdatedAt).toISOString() : null,
    };
  }

  if (Number(session.currentBlock) === 1) {
    const end = block1DeadlineMs(session);
    return {
      timeLeftSeconds: Math.max(0, Math.floor((end - now) / 1000)),
      timerMode: "student",
      phase: "block1",
      timerUpdatedAt: session.timerUpdatedAt ? new Date(session.timerUpdatedAt).toISOString() : null,
    };
  }

  const end2 = block2DeadlineMs(session);
  return {
    timeLeftSeconds: Math.max(0, Math.floor((end2 - now) / 1000)),
    timerMode: "student",
    phase: "block2",
    timerUpdatedAt: session.timerUpdatedAt ? new Date(session.timerUpdatedAt).toISOString() : null,
  };
}

function findQuestionInSession(session, questionId) {
  const list = Array.isArray(session.questions) ? session.questions : [];
  return list.find((q) => String(q && q.id) === String(questionId));
}

function assertStudentMaySaveAnswer(session, user, question) {
  if (session.pausedAt) {
    return { ok: false, message: "Сесію призупинено адміністратором." };
  }
  if (isServiceAccountUser(user)) return { ok: true };
  if (session.inBreak) {
    return { ok: false, message: "Під час перерви збереження відповідей недоступне." };
  }
  const qBlock = Number(question && question.block);
  // Однопредметний варіант — це один неперервний етап: усі питання належать обраному предмету,
  // навіть якщо за структурою він «другоденний». Перевірку блоку лишаємо лише звичайним сесіям.
  if (session.singleSubjectMode) {
    const end = block2DeadlineMs(session);
    if (!session.block2EndsAt || Date.now() > end) {
      return { ok: false, message: "Час тесту вичерпано або етап ще не розпочато." };
    }
    return { ok: true };
  }
  if (Number(session.currentBlock) === 1) {
    if (qBlock !== 1) {
      return { ok: false, message: "Зараз доступні лише завдання першого етапу." };
    }
    if (Date.now() > block1DeadlineMs(session)) {
      return { ok: false, message: "Час першого етапу вичерпано." };
    }
    return { ok: true };
  }
  if (Number(session.currentBlock) === 2) {
    if (qBlock !== 2) {
      return { ok: false, message: "Зараз доступні лише завдання другого етапу." };
    }
    if (!session.block2EndsAt || Date.now() > block2DeadlineMs(session)) {
      return { ok: false, message: "Час другого етапу вичерпано або етап ще не розпочато." };
    }
    return { ok: true };
  }
  return { ok: false, message: "Некоректний стан сесії." };
}

function isSessionTimeExpired(session) {
  if (!session || !session.startedAt) return false;
  const now = Date.now();
  const startTime = new Date(session.startedAt).getTime();
  const elapsedMs = now - startTime;
  return elapsedMs > MAX_SESSION_MS;
}

function getSessionTimeRemainingMs(session) {
  if (!session || !session.startedAt) return MAX_SESSION_MS;
  const now = Date.now();
  const startTime = new Date(session.startedAt).getTime();
  const elapsedMs = now - startTime;
  return Math.max(0, MAX_SESSION_MS - elapsedMs);
}

// ===== HELPERS =====

function parseMapValue(v) {
  if (typeof v !== "string") return v;
  const t = v.trim();
  if (
    (t.startsWith("{") && t.endsWith("}")) ||
    (t.startsWith("[") && t.endsWith("]"))
  ) {
    try {
      return JSON.parse(t);
    } catch {
      return v;
    }
  }
  return v;
}

function getAnswersObject(session) {
  if (!session || session.answers === undefined || session.answers === null) {
    return {};
  }

  const raw = session.answers;

  if (raw instanceof Map) {
    return Object.fromEntries(
      [...raw.entries()].map(([k, val]) => [k, parseMapValue(val)])
    );
  }

  if (Array.isArray(raw)) {
    const migrated = {};
    raw.forEach((entry) => {
      if (!entry || typeof entry !== "object") return;
      const questionId = entry.questionId;
      if (questionId === undefined || questionId === null) return;
      migrated[questionId] = parseMapValue(entry.answer);
    });
    return migrated;
  }

  if (typeof raw === "object") {
    const out = {};
    Object.entries(raw).forEach(([k, val]) => {
      out[k] = parseMapValue(val);
    });
    return out;
  }

  return {};
}

function normalizeType(type) {
  const x = String(type || "").toLowerCase();
  if (x === "single_choice" || x === "single") return "single";
  if (x === "matching" || x === "match") return "match";
  if (x === "open_numeric" || x === "open" || x === "number") return "open";
  if (x === "structured_open") return "structured_open";
  if (x === "multi_select") return "multi_select";
  if (x === "sequence") return "sequence";
  if (x === "cloze_matching") return "cloze_matching";
  return x;
}

const SUBJECT_DISPLAY_TO_SLUG = {
  "Українська мова": "ukr_language",
  Математика: "math",
  "Історія України": "history",
  "Англійська мова": "english",
  "Українська література": "ukr_literature",
  Хімія: "chemistry",
  Фізика: "physics",
  Географія: "geography",
  Біологія: "biology",
};

const SUBJECT_ORDER = [
  "ukr_language",
  "math",
  "history",
  "english",
  "ukr_literature",
  "chemistry",
  "physics",
  "geography",
  "biology",
];

function sessionSubjectSlug(question) {
  if (!question) return "";
  if (question.subject && SUBJECT_DISPLAY_TO_SLUG[question.subject]) {
    return SUBJECT_DISPLAY_TO_SLUG[question.subject];
  }
  return String(question.subject || "").trim();
}

function answerIsNonEmptyLoose(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.some((x) => String(x ?? "").trim() !== "");
  if (typeof value === "object") return Object.values(value).some((x) => String(x ?? "").trim() !== "");
  return String(value).trim() !== "";
}

function isEnglishContainerQuestion(question) {
  if (!question) return false;
  const slug = sessionSubjectSlug(question);
  if (slug !== "english") return false;
  const id = String(question.id || "").toLowerCase();
  return /^english_task\d+$/.test(id);
}

function buildAnsweredSummary(sessionQuestions, answersMap) {
  const questionTotals = {};
  const answeredCounts = {};
  const included = new Set();
  (Array.isArray(sessionQuestions) ? sessionQuestions : []).forEach((q) => {
    if (isEnglishContainerQuestion(q)) return;
    const slug = sessionSubjectSlug(q);
    if (!slug) return;
    included.add(slug);
    questionTotals[slug] = (questionTotals[slug] || 0) + 1;
    if (answerIsNonEmptyLoose(answersMap[q.id])) {
      answeredCounts[slug] = (answeredCounts[slug] || 0) + 1;
    }
  });
  const subjects = SUBJECT_ORDER.filter((slug) => included.has(slug));
  subjects.forEach((slug) => {
    if (answeredCounts[slug] == null) answeredCounts[slug] = 0;
    if (questionTotals[slug] == null) questionTotals[slug] = 0;
  });
  return { answeredCounts, questionTotals, subjects };
}

function answerToMapString(value) {
  if (value !== null && typeof value === "object") {
    return JSON.stringify(value);
  }
  if (value === undefined || value === null) {
    return "";
  }
  return String(value);
}

function normalizeText(value) {
  return String(value ?? "").trim();
}

function areMatchAnswersEqual(userAnswer, correctAnswer) {
  if (
    typeof userAnswer !== "object" ||
    userAnswer === null ||
    typeof correctAnswer !== "object" ||
    correctAnswer === null
  ) {
    return false;
  }

  const userKeys = Object.keys(userAnswer).sort();
  const correctKeys = Object.keys(correctAnswer).sort();

  if (userKeys.length !== correctKeys.length) return false;

  for (let i = 0; i < userKeys.length; i++) {
    if (userKeys[i] !== correctKeys[i]) return false;

    const key = userKeys[i];
    if (normalizeText(userAnswer[key]) !== normalizeText(correctAnswer[key])) {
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
  if (!question) return false;

  const hist = sessionSubjectSlug(question) === "history";
  const corrSingle =
    question.correct !== undefined && question.correct !== null
      ? question.correct
      : question.correctAnswer;

  if (!question.type || question.type === "single") {
    if (hist) {
      return historySingleChoiceEqual(userAnswer, corrSingle);
    }
    return userAnswer === question.correct;
  }

  if (normalizeType(question.type) === "open") {
    const corr =
      question.correct !== undefined && question.correct !== null
        ? question.correct
        : question.correctAnswer;
    if (hist) {
      return openAnswersEquivalent(normalizeHistoryString(userAnswer), normalizeHistoryString(corr));
    }
    return openAnswersEquivalent(userAnswer, corr);
  }

  if (question.type === "structured_open") {
    const corr = question.correct;
    if (corr === null || typeof corr !== "object" || Array.isArray(corr)) return false;
    return hist ? historyMatchRecordsEqual(userAnswer, corr) : areMatchAnswersEqual(userAnswer, corr);
  }

  if (question.type === "match") {
    return hist
      ? historyMatchRecordsEqual(userAnswer, question.correct)
      : areMatchAnswersEqual(userAnswer, question.correct);
  }

  if (question.type === "cloze_matching") {
    const corr = question.correct;
    if (corr !== null && typeof corr === "object" && !Array.isArray(corr)) {
      return hist ? historyMatchRecordsEqual(userAnswer, corr) : areMatchAnswersEqual(userAnswer, corr);
    }
    return hist
      ? normalizeHistoryString(userAnswer) === normalizeHistoryString(question.correct)
      : normalizeText(userAnswer) === normalizeText(question.correct);
  }

  if (question.type === "sequence") {
    if (question.correct == null) return false;
    return hist
      ? historySequenceEqual(userAnswer, question.correct)
      : arraysEqualOrdered(userAnswer, question.correct);
  }

  if (question.type === "multi_select") {
    if (question.correct == null) return false;
    return hist
      ? historyMultiSelectEqual(userAnswer, question.correct)
      : multiSelectAnswersEqual(userAnswer, question.correct);
  }

  return false;
}

function formatAnswerForAdmin(answer) {
  if (answer === null || answer === undefined) return "—";

  if (typeof answer === "object") {
    return Object.entries(answer)
      .map(([key, value]) => `${key} -> ${value}`)
      .join(", ");
  }

  const text = String(answer).trim();
  return text === "" ? "—" : text;
}

async function getUserById(userId) {
  if (userId === undefined || userId === null || userId === "") return null;
  return User.findById(userId).lean();
}

function getUserSurname(user) {
  return user?.surname || "";
}

function getUserName(user) {
  return user?.name || "";
}

function getUserClass(user) {
  return user?.class || "";
}

function getUserElectiveSubject(user) {
  return user?.electiveSubject || "";
}

function getSessionQuestions(session) {
  if (Array.isArray(session?.questions) && session.questions.length > 0) {
    return session.questions;
  }
  // Порожчий знімок однопредметної сесії не заміняємо всім банком питань —
  // інакше в звіт потрапляють інші предмети/варіанти.
  if (session && session.singleSubjectMode) return [];
  return getMergedQuestions();
}

function isSameQuestionId(leftId, rightId) {
  const left = String(leftId ?? "");
  const right = String(rightId ?? "");
  if (left === right) return true;

  const leftNum = Number(left);
  const rightNum = Number(right);

  if (Number.isNaN(leftNum) || Number.isNaN(rightNum)) return false;
  return leftNum === rightNum;
}

function resolveSessionId(session) {
  if (session.id) return session.id;
  if (session._id) return session._id.toString();
  return "";
}

/** Поля сесії, яких браузер учня бачити не повинен: знімок питань із відповідями, бали, звіт для адмінки. */
const SESSION_PRIVATE_FIELDS = [
  "questions",
  "adminReport",
  "subjectResults",
  "scores",
  "maxScores",
  "scoringBreakdown",
  "manualReview",
];

async function attachElectiveName(session) {
  const plain =
    session && typeof session.toJSON === "function"
      ? session.toJSON()
      : { ...session };
  SESSION_PRIVATE_FIELDS.forEach((f) => delete plain[f]);
  const eid = plain.electiveSubjectId;
  if (!eid || !mongoose.isValidObjectId(String(eid))) {
    return { ...plain, electiveSubject: "" };
  }
  const sub = await Subject.findById(eid).select("name").lean();
  const slug = sub?.name || "";
  const variant = require("../helpers/variants").normalizeVariantNumber(plain.variant);
  const electiveDisplay =
    plain.singleSubjectMode && plain.singleSubject
      ? subjectSlugToDisplay(plain.singleSubject)
      : subjectSlugToDisplay(slug);
  return { ...plain, variant, electiveSubject: electiveDisplay };
}

function getBlock2SubjectSlugs(questions) {
  const list = Array.isArray(questions) ? questions : [];
  return new Set(
    list
      .filter((q) => Number(q && q.block) === 2)
      .map((q) => normalizeSubjectSlug(q && q.subject))
      .filter(Boolean)
  );
}

async function ensureSessionElectiveQuestionsUpToDate(session, user) {
  if (!session || !user) return { updated: false };
  if (session.isFinished || session.status !== "active") return { updated: false };
  // Знімок однопредметного варіанта не пересобираємо: інакше можна «підтягнути» інші предмети.
  if (session.singleSubjectMode) return { updated: false };

  const electiveSlug = normalizeSubjectSlug(getUserElectiveSubject(user));
  if (!electiveSlug) return { updated: false };

  const questions = Array.isArray(session.questions) ? session.questions : [];
  const block2Subjects = getBlock2SubjectSlugs(questions);
  const hasHistory = block2Subjects.has("history");
  const hasElective = block2Subjects.has(electiveSlug);
  const needsRebuild =
    questions.length === 0 || !hasHistory || !hasElective;

  if (!needsRebuild) return { updated: false };

  const buildResult = await buildTestQuestionsForUser({
    electiveSubject: electiveSlug,
    testVariant: session.variant || 1,
  });

  if (!buildResult.ok) {
    return { updated: false, error: buildResult.message || "buildTestQuestionsForUser failed" };
  }

  session.questions = buildResult.testQuestions;
  const newSubjectDoc = await Subject.findOne({
    name: String(electiveSlug).trim(),
  }).lean();
  if (newSubjectDoc) {
    session.electiveSubjectId = newSubjectDoc._id;
  }
  await session.save();

  return { updated: true };
}

async function buildSessionReport(sessionInput) {
  const questions = getSessionQuestions(sessionInput);
  const user = await getUserById(sessionInput.userId);

  const session = {
    ...sessionInput,
    answers: getAnswersObject(sessionInput),
  };

  let correctCount = 0;
  const detailedResults = [];
  const subjectStats = {};

  Object.entries(session.answers).forEach(([questionId, userAnswer]) => {
    const question = questions.find((q) => isSameQuestionId(q.id, questionId));
    if (!question) return;

    const subject = question.subject || "Без предмета";

    if (!subjectStats[subject]) {
      subjectStats[subject] = {
        totalAnswered: 0,
        correct: 0,
        wrong: 0,
        score: 0,
      };
    }

    const isCorrect = isAnswerCorrect(question, userAnswer);

    subjectStats[subject].totalAnswered++;

    if (isCorrect) {
      correctCount++;
      subjectStats[subject].correct++;
      subjectStats[subject].score++;
    } else {
      subjectStats[subject].wrong++;
    }

    detailedResults.push({
      questionId: question.id,
      subject,
      block: question.block,
      question: question.question,
      userAnswer,
      correctAnswer: question.correct,
      isCorrect,
    });
  });

  const totalAnswered = Object.keys(session.answers).length;
  const wrongCount = totalAnswered - correctCount;

  const sid = resolveSessionId(sessionInput);

  const uid =
    user && user._id
      ? user._id.toString()
      : session.userId && session.userId.toString
        ? session.userId.toString()
        : String(session.userId ?? "");

  const adminReport = {
    sessionId: sid,
    userId: uid,
    surname: getUserSurname(user),
    name: getUserName(user),
    class: getUserClass(user),
    startedAt: session.startedAt,
    finishedAt: session.finishedAt || null,
    subjectResults: subjectStats,
    answers: detailedResults.map((item) => ({
      subject: item.subject,
      block: item.block,
      question: item.question,
      userAnswer: formatAnswerForAdmin(item.userAnswer),
      correctAnswer: formatAnswerForAdmin(item.correctAnswer),
      status: item.isCorrect ? "правильно" : "неправильно",
    })),
  };

  return {
    totalAnswered,
    correctCount,
    wrongCount,
    subjectStats,
    detailedResults,
    adminReport,
  };
}

async function persistAnnulledSessionDoc(session) {
  const answers = getAnswersObject(session);
  const scoring = await scoreWholeTest(session.toObject(), answers);
  const zeroScores = {};
  Object.keys(scoring.scores).forEach((k) => {
    zeroScores[k] = 0;
  });
  const zeroPercentages = {};
  Object.keys(scoring.percentages || {}).forEach((k) => {
    zeroPercentages[k] = 0;
  });

  session.status = "finished";
  session.isFinished = true;
  session.finishedAt = new Date();
  session.annulled = true;
  session.scores = zeroScores;
  session.maxScores = scoring.maxScores;
  session.scoringBreakdown = {
    ...scoring.scoringBreakdown,
    totalScore: 0,
    percentage: 0,
    percentages: zeroPercentages,
    annulled: true,
    annulReason: "fullscreen_exit",
  };

  const report = await buildSessionReport(session.toJSON());
  session.adminReport = report.adminReport;
  session.subjectResults = report.subjectStats;
  await session.save();

  const summary = buildAnsweredSummary(session.questions, answers);
  return {
    success: true,
    annulled: true,
    violationCount: session.fullscreenExitCount || 0,
    scores: zeroScores,
    maxScores: scoring.maxScores,
    totalScore: 0,
    maxScore: scoring.maxScore,
    percentage: 0,
    percentages: zeroPercentages,
    scoringBreakdown: session.scoringBreakdown,
    answeredCounts: summary.answeredCounts,
    questionTotals: summary.questionTotals,
    subjects: summary.subjects,
  };
}

// ===== START SESSION =====
exports.startSession = async (req, res) => {
  try {
    const { userId, electiveSubject, variant: variantBody, accessCode: accessCodeBody } = req.body;
    let testVariant = normalizeTestVariant(variantBody);
    const accessCode = String(accessCodeBody ?? "").trim();
    const compHelpers = require("../helpers/computers");
    const startComputerNumber = compHelpers.normalizeComputerNumber(req.body.computerNumber);
    if (startComputerNumber && (await compHelpers.isComputerBlocked(startComputerNumber))) {
      return res.status(403).json({
        success: false,
        message: `Комп'ютер № ${startComputerNumber} заблоковано адміністратором.`,
      });
    }

    if (!userId || !mongoose.isValidObjectId(String(userId))) {
      return res.status(400).json({
        success: false,
        message: "Некоректний ідентифікатор користувача",
      });
    }

    const user = await User.findById(userId).lean();
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Користувача не знайдено",
      });
    }

    // Учні не обирають варіант: його задає адміністратор у «Доступ учнів». Службові акаунти — як передали.
    if (!isServiceAccountUser(user)) {
      testVariant = await getStudentVariant();
    }

    const variantMode = await getVariantMode(testVariant);
    const singleSubjectVariant = variantMode.singleSubjectMode;
    const rawElective = electiveSubject || getUserElectiveSubject(user);
    const resolvedElectiveSubject = normalizeSubjectSlug(rawElective);
    const dbElective = normalizeSubjectSlug(getUserElectiveSubject(user));
    const electiveLockedStudent =
      !singleSubjectVariant &&
      dbElective &&
      resolvedElectiveSubject !== dbElective &&
      !isServiceAccountUser(user);
    if (electiveLockedStudent) {
      return res.status(400).json({
        success: false,
        message:
          "Для вашого акаунта призначено інший предмет за вибором. Оберіть лише призначений предмет.",
      });
    }
    const buildResult = await buildTestQuestionsForUser({
      electiveSubject: resolvedElectiveSubject,
      testVariant,
      variantMode,
    });

    if (!buildResult.ok) {
      return res.status(400).json({
        success: false,
        message: buildResult.message,
      });
    }

    // В однопредметному варіанті "предмет сесії" — це обраний предмет варіанта, а не електив учня.
    const sessionSubjectSlug = singleSubjectVariant ? variantMode.singleSubject : resolvedElectiveSubject;
    let electiveDoc;
    if (singleSubjectVariant) {
      try {
        electiveDoc = await Subject.findOneAndUpdate(
          { name: sessionSubjectSlug },
          {
            $setOnInsert: {
              name: sessionSubjectSlug,
              day: variantMode.block,
              isRequired: ["ukr_language", "math", "history"].includes(sessionSubjectSlug),
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true }
        ).lean();
      } catch (e) {
        // Паралельні сесії могли встигнути створити той самий предмет.
        if (e && e.code === 11000) {
          electiveDoc = await Subject.findOne({ name: sessionSubjectSlug }).lean();
        } else {
          throw e;
        }
      }
    } else {
      electiveDoc = await Subject.findOne({ name: sessionSubjectSlug }).lean();
    }

    if (!electiveDoc) {
      return res.status(400).json({
        success: false,
        message: "Предмет на вибір не знайдено в базі. Перезапустіть сервер після сиду предметів.",
      });
    }

    if (!isServiceAccountUser(user)) {
      const open = await getTestingOpen();
      if (!open) {
        return res.status(403).json({
          success: false,
          message: "Тестування зараз закрито. Очікуйте вказівок адміністратора.",
        });
      }
      const { stage1Code } = await getAccessCodes();
      if (accessCode !== stage1Code) {
        return res.status(400).json({
          success: false,
          message: "Невірний код доступу до першого етапу.",
        });
      }
    }

    const sessionFields = {
      userId,
      electiveSubjectId: electiveDoc._id,
      questions: buildResult.testQuestions,
      durationMinutes: variantMode.timerMinutes,
      status: "active",
      // Однопредметний тест іде одним етапом: currentBlock=2 дозволяє завершити сесію без
      // перерви/коду другого етапу. Питання при цьому зберігають свій природний block у знімку.
      currentBlock: singleSubjectVariant ? 2 : 1,
      answers: new Map(),
      variant: testVariant,
      singleSubjectMode: singleSubjectVariant,
      singleSubject: singleSubjectVariant ? variantMode.singleSubject : "",
      // нова сесія належить поточному періоду (іспит, що проходить зараз), а не періоду старого акаунта
      periodId: (await require("../helpers/periods").getCurrentPeriodId()) || user.periodId,
      computerNumber: compHelpers.isHiddenComputer(startComputerNumber) ? "" : startComputerNumber,
      questionsTotal: Array.isArray(buildResult.testQuestions) ? buildResult.testQuestions.length : 0,
    };

    if (!isServiceAccountUser(user)) {
      if (singleSubjectVariant) {
        sessionFields.block1EndsAt = null;
        sessionFields.block2EndsAt = new Date(Date.now() + sessionTimerSeconds(sessionFields) * 1000);
        sessionFields.inBreak = false;
      } else {
        sessionFields.block1EndsAt = new Date(Date.now() + sessionTimerSeconds(sessionFields) * 1000);
        sessionFields.block2EndsAt = null;
        sessionFields.inBreak = false;
      }
    }

    const session = await Session.create(sessionFields);
    if (startComputerNumber) {
      compHelpers
        .touchComputer(startComputerNumber, req, {
          lastPage: "test",
          lastSessionId: String(session._id),
          lastLogin: user.login || "",
          lastUserName: `${user.surname || ""} ${user.name || ""}`.trim(),
        })
        .then(() => require("./computerController").emitComputerState(startComputerNumber))
        .catch(() => {});
    }

    console.log("Session created:", {
      variant: testVariant,
      ukr: buildResult.block1UkrCount,
      math: buildResult.block1MathCount,
    });

    console.log(
      `[debug][start-session] sessionId=${session._id} variant=${testVariant} subjects=${[
        ...buildResult.selectedSubjects.block1,
        ...buildResult.selectedSubjects.block2Required,
        ...(Array.isArray(buildResult.selectedSubjects.block2Electives)
          ? buildResult.selectedSubjects.block2Electives
          : [buildResult.selectedSubjects.block2Elective]),
      ].join(", ")} block1Count=${buildResult.blockStats.block1} block2Count=${buildResult.blockStats.block2}`
    );

    const sessionJson = await attachElectiveName(session);
    res.json({ success: true, session: sessionJson });
  } catch (err) {
    console.error("[startSession]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

// ===== SAVE ANSWER =====
exports.saveAnswer = async (req, res) => {
  try {
    const { questionId, answer, sessionId } = req.body;

    if (!sessionId || !mongoose.isValidObjectId(String(sessionId))) {
      return res.status(404).json({ success: false });
    }

    const qid = String(questionId);
    const stored = answerToMapString(answer);

    const session = await Session.findById(sessionId);
    if (!session || session.isFinished || session.annulled) {
      return res.status(404).json({ success: false });
    }

    // Перевірити максимальний час сесії (6 годин)
    if (isSessionTimeExpired(session)) {
      // Завершити сесію через timeout
      session.isFinished = true;
      session.status = "finished";
      session.finishedAt = new Date();
      await session.save();
      return res.status(403).json({
        success: false,
        message: "Максимальний час тестування (6 годин) вичерпано. Сесію завершено.",
        sessionExpired: true,
      });
    }

    const user = await getUserById(session.userId);
    const question = findQuestionInSession(session, qid);
    if (!question) {
      return res.status(400).json({ success: false, message: "Завдання не знайдено в сесії." });
    }

    const gate = assertStudentMaySaveAnswer(session, user, question);
    if (!gate.ok) {
      return res.status(403).json({ success: false, message: gate.message || "Збереження недоступне." });
    }

    const updated = await Session.findOneAndUpdate(
      {
        _id: sessionId,
        isFinished: { $ne: true },
        annulled: { $ne: true },
      },
      { $set: { [`answers.${qid}`]: stored } },
      { new: true, runValidators: true }
    );

    if (!updated) {
      return res.status(404).json({ success: false });
    }

    res.json({ success: true });
  } catch (err) {
    console.error("[saveAnswer]", err);
    res.status(500).json({ success: false });
  }
};

// ===== GET SESSION =====
exports.getSessionById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(String(id))) {
      return res.status(404).json({ success: false });
    }

    const session = await Session.findById(id);

    if (!session) {
      return res.status(404).json({ success: false });
    }

    // Перевірити максимальний час сесії
    if (isSessionTimeExpired(session) && !session.isFinished && !session.annulled) {
      session.isFinished = true;
      session.status = "finished";
      session.finishedAt = new Date();
      await session.save();
      return res.status(403).json({
        success: false,
        message: "Максимальний час тестування (6 годин) вичерпано. Сесію завершено.",
        sessionExpired: true,
      });
    }

    const user = await getUserById(session.userId);
    const syncResult = await ensureSessionElectiveQuestionsUpToDate(session, user);
    if (syncResult.updated) {
      console.log(`[getSessionById] Questions resynced for session ${id}`);
    } else if (syncResult.error) {
      console.error(`[getSessionById] Questions resync failed for ${id}:`, syncResult.error);
    }
    
    const json = await attachElectiveName(session);
    const answers = getAnswersObject(session);
    const timer = buildTimerForSession(session, user);

    res.json({
      success: true,
      session: json,
      answers,
      timer,
    });
  } catch (err) {
    console.error("[getSessionById]", err);
    res.status(500).json({ success: false });
  }
};

// ===== UPDATE BLOCK ===== (лише службові сесії без окремих таймерів учнів)
exports.updateBlock = async (req, res) => {
  try {
    const { sessionId, currentBlock } = req.body;

    if (!sessionId || !mongoose.isValidObjectId(String(sessionId))) {
      return res.status(404).json({ success: false });
    }

    const existing = await Session.findById(sessionId);
    if (!existing || existing.isFinished || existing.annulled) {
      return res.status(404).json({ success: false });
    }

    const user = await getUserById(existing.userId);
    if (!isServiceAccountUser(user) && existing.block1EndsAt) {
      return res.status(403).json({
        success: false,
        message: "Для учнівського режиму використовуйте перерву та код другого етапу.",
      });
    }

    if (Number(currentBlock) === 2) {
      const syncResult = await ensureSessionElectiveQuestionsUpToDate(existing, user);
      if (syncResult.error) {
        return res.status(400).json({
          success: false,
          message: "Не вдалося синхронізувати питання для другого етапу.",
        });
      }
    }

    const session = await Session.findOneAndUpdate(
      {
        _id: sessionId,
        isFinished: { $ne: true },
        annulled: { $ne: true },
      },
      { $set: { currentBlock } },
      { new: true }
    );

    if (!session) {
      return res.status(404).json({ success: false });
    }

    res.json({ success: true });
  } catch (err) {
    console.error("[updateBlock]", err);
    res.status(500).json({ success: false });
  }
};

// ===== FINISH BLOCK 1 → ПЕРЕРВА (учні) =====
exports.finishBlock1 = async (req, res) => {
  try {
    const { sessionId } = req.body;

    if (!sessionId || !mongoose.isValidObjectId(String(sessionId))) {
      return res.status(404).json({ success: false });
    }

    const session = await Session.findById(sessionId);
    if (!session || session.isFinished || session.annulled) {
      return res.status(404).json({ success: false });
    }

    const user = await getUserById(session.userId);
    const syncResult = await ensureSessionElectiveQuestionsUpToDate(session, user);
    if (syncResult.error) {
      return res.status(400).json({
        success: false,
        message: "Не вдалося синхронізувати питання для другого етапу.",
      });
    }

    if (isServiceAccountUser(user)) {
      return res.status(400).json({
        success: false,
        message: "У службовому режимі використовуйте стандартний перехід між блоками.",
      });
    }

    if (session.inBreak) {
      return res.json({ success: true });
    }

    if (Number(session.currentBlock) !== 1) {
      return res.status(400).json({
        success: false,
        message: "Перший етап уже завершено.",
      });
    }

    await Session.updateOne(
      { _id: sessionId, isFinished: { $ne: true }, annulled: { $ne: true } },
      { $set: { inBreak: true } }
    );

    res.json({ success: true });
  } catch (err) {
    console.error("[finishBlock1]", err);
    res.status(500).json({ success: false });
  }
};

// ===== START BLOCK 2 (код другого етапу) =====
exports.startBlock2 = async (req, res) => {
  try {
    const { sessionId, accessCode: accessCodeBody } = req.body;
    const accessCode = String(accessCodeBody ?? "").trim();

    if (!sessionId || !mongoose.isValidObjectId(String(sessionId))) {
      return res.status(404).json({ success: false });
    }

    const { stage2Code } = await getAccessCodes();
    if (accessCode !== stage2Code) {
      return res.status(400).json({
        success: false,
        message: "Невірний код доступу до другого етапу.",
      });
    }

    const session = await Session.findById(sessionId);
    if (!session || session.isFinished || session.annulled) {
      return res.status(404).json({ success: false });
    }

    const user = await getUserById(session.userId);
    if (isServiceAccountUser(user)) {
      return res.status(400).json({
        success: false,
        message: "У службовому режимі використовуйте стандартний перехід між блоками.",
      });
    }

    if (!session.inBreak || Number(session.currentBlock) !== 1) {
      return res.status(400).json({
        success: false,
        message: "Спочатку завершіть перший етап і дочекайтесь перерви.",
      });
    }

    const block2EndsAt = new Date(Date.now() + sessionTimerSeconds(session) * 1000);

    const updated = await Session.findOneAndUpdate(
      {
        _id: sessionId,
        isFinished: { $ne: true },
        annulled: { $ne: true },
        inBreak: true,
        currentBlock: 1,
      },
      { $set: { inBreak: false, currentBlock: 2, block2EndsAt } },
      { new: true }
    );

    if (!updated) {
      return res.status(400).json({
        success: false,
        message: "Не вдалося розпочати другий етап. Оновіть сторінку.",
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error("[startBlock2]", err);
    res.status(500).json({ success: false });
  }
};

// ===== FINISH SESSION =====
exports.finishSession = async (req, res) => {
  try {
    const { sessionId } = req.body;

    if (!sessionId || !mongoose.isValidObjectId(String(sessionId))) {
      return res.status(404).json({ success: false });
    }

    const session = await Session.findById(sessionId);

    if (!session) {
      return res.status(404).json({ success: false });
    }

    if (session.annulled && session.isFinished) {
      const answers = getAnswersObject(session);
      const summary = buildAnsweredSummary(session.questions, answers);
      return res.json({
        success: true,
        annulled: true,
        scores: session.scores || {},
        maxScores: session.maxScores || {},
        totalScore: 0,
        maxScore: session.scoringBreakdown?.maxScore ?? null,
        percentage: 0,
        percentages: session.scoringBreakdown?.percentages || {},
        scoringBreakdown: session.scoringBreakdown || {},
        answeredCounts: summary.answeredCounts,
        questionTotals: summary.questionTotals,
        subjects: summary.subjects,
      });
    }

    if (session.isFinished || session.status === "finished") {
      return res.status(400).json({
        success: false,
        message: "Сесію вже завершено",
      });
    }

    if (session.inBreak) {
      return res.status(400).json({
        success: false,
        message: "Завершіть перерву та розпочніть другий етап (код доступу), перш ніж фінішувати тест.",
      });
    }

    if (session.currentBlock !== 2) {
      return res.status(400).json({
        success: false,
        message: "Тест можна завершити лише після переходу до блоку 2",
      });
    }

    session.status = "finished";
    session.isFinished = true;
    session.finishedAt = new Date();

    const answers = getAnswersObject(session);
    const scoring = await scoreWholeTest(session.toObject(), answers);
    const summary = buildAnsweredSummary(session.questions, answers);

    const report = await buildSessionReport(session.toJSON());

    session.adminReport = report.adminReport;
    session.subjectResults = report.subjectStats;
    session.scores = scoring.scores;
    session.maxScores = scoring.maxScores;
    session.scoringBreakdown = scoring.scoringBreakdown;
    await session.save();

    res.json({
      success: true,
      scores: scoring.scores,
      maxScores: scoring.maxScores,
      totalScore: scoring.totalScore,
      maxScore: scoring.maxScore,
      percentage: scoring.percentage,
      percentages: scoring.percentages,
      scoringBreakdown: scoring.scoringBreakdown,
      answeredCounts: summary.answeredCounts,
      questionTotals: summary.questionTotals,
      subjects: summary.subjects,
    });
  } catch (err) {
    console.error("[finishSession]", err);
    res.status(500).json({ success: false });
  }
};

// ===== FULLSCREEN ANTI-CHEAT =====
exports.reportFullscreenExit = async (req, res) => {
  try {
    const { sessionId } = req.body;

    if (!sessionId || !mongoose.isValidObjectId(String(sessionId))) {
      return res.status(400).json({ success: false, message: "Некоректний sessionId" });
    }

    const sessionPre = await Session.findById(sessionId).lean();
    if (!sessionPre) {
      return res.status(404).json({ success: false });
    }
    const sessionUser = await User.findById(sessionPre.userId).lean();
    if (sessionUser && isServiceAccountUser(sessionUser)) {
      return res.json({
        success: true,
        violationCount: sessionPre.fullscreenExitCount || 0,
        annulled: false,
        serviceAccountNoop: true,
      });
    }

    const updated = await Session.findOneAndUpdate(
      {
        _id: sessionId,
        isFinished: { $ne: true },
        annulled: { $ne: true },
      },
      { $inc: { fullscreenExitCount: 1 } },
      { new: true }
    );

    if (!updated) {
      const existing = await Session.findById(sessionId);
      if (!existing) {
        return res.status(404).json({ success: false });
      }
      return res.json({
        success: true,
        violationCount: existing.fullscreenExitCount || 0,
        annulled: Boolean(existing.annulled),
        alreadyFinished: Boolean(existing.isFinished || existing.status === "finished"),
      });
    }

    const count = updated.fullscreenExitCount || 0;
    // адмінка одразу бачить попередження / анулювання на картці комп'ютера
    const notifyComputer = () => {
      if (updated.computerNumber) require("./computerController").emitComputerState(updated.computerNumber);
    };
    /** Два виходи з попередженням; третій вихід — анулювання сесії. */
    const FULLSCREEN_EXITS_BEFORE_ANNUL = 3;
    if (count < FULLSCREEN_EXITS_BEFORE_ANNUL) {
      notifyComputer();
      return res.json({
        success: true,
        violationCount: count,
        annulled: false,
      });
    }

    const payload = await persistAnnulledSessionDoc(updated);
    notifyComputer();
    return res.json(payload);
  } catch (err) {
    console.error("[reportFullscreenExit]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

// ===== UPDATE USER ELECTIVE SUBJECT =====
exports.updateUserElectiveSubject = async (req, res) => {
  try {
    const { userId, electiveSubject } = req.body;

    if (!userId || !mongoose.isValidObjectId(String(userId))) {
      return res.status(400).json({
        success: false,
        message: "Некоректний ідентифікатор користувача",
      });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Користувача не знайдено",
      });
    }

    // Оновити electiveSubject користувача
    user.electiveSubject = String(electiveSubject || "").trim();
    await user.save();

    res.json({ success: true });
  } catch (err) {
    console.error("[updateUserElectiveSubject]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

// ===== RESULT =====
exports.getResult = async (req, res) => {
  try {
    const { sessionId } = req.params;

    if (!mongoose.isValidObjectId(String(sessionId))) {
      return res.status(404).json({ success: false });
    }

    const session = await Session.findById(sessionId).lean();

    if (!session) {
      return res.status(404).json({ success: false });
    }

    const report = await buildSessionReport(session);

    // Завжди перераховуємо результат на актуальній логіці скорингу.
    const answers = getAnswersObject(session);
    const scoring = await scoreWholeTest(session, answers);
    const scores = scoring.scores;
    const maxScores = scoring.maxScores;
    const scoringBreakdown = scoring.scoringBreakdown;
    const totalScore = scoring.totalScore;
    const maxScore = scoring.maxScore;
    const percentage = scoring.percentage;
    const percentages = scoring.percentages;

    await Session.findByIdAndUpdate(sessionId, {
      $set: {
        scores,
        maxScores,
        scoringBreakdown,
      },
    }).catch(() => null);

    res.json({
      success: true,
      subjectStats: report.subjectStats,
      correctCount: report.correctCount,
      scores,
      maxScores,
      totalScore,
      maxScore,
      percentage,
      percentages,
      scoringBreakdown,
    });
  } catch (err) {
    console.error("[getResult]", err);
    res.status(500).json({ success: false });
  }
};

// Адмін-результати: див. controllers/adminController.js
