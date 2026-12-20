/**
 * Підрахунок балів НМТ (сесія): часткові бали за типом завдання.
 * Джерело відповіді: session.answers[questionId]; ключі — question.id.
 * Контейнерні english_task* не оцінюються.
 */

const { openAnswersEquivalent } = require("../helpers/openAnswerCompare");
const {
  normalizeHistoryString,
  normalizeHistoryMatchObject,
  historySingleChoiceEqual,
} = require("../helpers/historyAnswerNormalize");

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

const SUBJECT_MAX_CAPS = {
  math: 32,
  history: 54,
};

function normalizeSubjectSlug(subject) {
  const raw = String(subject || "").trim();
  if (!raw) return "";
  if (SUBJECT_DISPLAY_TO_SLUG[raw]) return SUBJECT_DISPLAY_TO_SLUG[raw];
  return raw.toLowerCase();
}

function normalizeText(value) {
  return String(value ?? "").trim();
}

function uaOptionToLatinLetter(ch) {
  const s = String(ch || "").trim();
  const map = {
    A: "A",
    B: "B",
    C: "C",
    D: "D",
    E: "E",
    "\u0410": "A",
    "\u0411": "B",
    "\u0412": "C",
    "\u0413": "D",
    "\u0414": "E",
  };
  if (map[s] != null) return map[s];
  if (/^[A-Ea-e]$/.test(s)) return s.toUpperCase();
  return s;
}

function isNonEmptyAnswer(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.some((x) => String(x ?? "").trim() !== "");
  if (typeof value === "object") return Object.keys(value).length > 0 && Object.values(value).some((x) => String(x ?? "").trim() !== "");
  return String(value).trim() !== "";
}

function arraysEqualOrdered(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  return a.every((v, i) => String(v) === String(b[i]));
}

/** matching: рядок «ГАДВ» → { "1":"D", "2":"A", ... } */
function matchingStringToObject(str) {
  const raw = String(str || "").trim();
  if (!raw) return null;
  const out = {};
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (!ch || !/\S/.test(ch)) continue;
    out[String(i + 1)] = uaOptionToLatinLetter(ch);
  }
  return Object.keys(out).length ? out : null;
}

function getCorrect(question) {
  if (question == null) return undefined;
  if (question.correct !== undefined && question.correct !== null) return question.correct;
  if (question.correctAnswer !== undefined) return question.correctAnswer;
  return undefined;
}

function normalizeMatchingCorrect(correct) {
  if (correct && typeof correct === "object" && !Array.isArray(correct)) return correct;
  if (typeof correct === "string") return matchingStringToObject(correct);
  return null;
}

function isEnglishContainerQuestion(q) {
  if (!q) return false;
  if (normalizeSubjectSlug(q.subject) !== "english") return false;
  const id = String(q.id || "").toLowerCase();
  return /^english_task\d+$/.test(id);
}

function isEnglishGroupedMatchingContainerQuestion(q, allQuestions) {
  if (!q || normalizeSubjectSlug(q.subject) !== "english") return false;
  if (canonicalType(q) !== "matching") return false;
  const qn = Number(q.questionNumber);
  if (!Number.isFinite(qn)) return false;
  const list = Array.isArray(allQuestions) ? allQuestions : [];
  if (qn === 1) {
    return list.some((item) => {
      if (!item || normalizeSubjectSlug(item.subject) !== "english") return false;
      const n = Number(item.questionNumber);
      return Number.isFinite(n) && n >= 2 && n <= 5;
    });
  }
  if (qn === 11) {
    return list.some((item) => {
      if (!item || normalizeSubjectSlug(item.subject) !== "english") return false;
      const n = Number(item.questionNumber);
      return Number.isFinite(n) && n >= 12 && n <= 16;
    });
  }
  return false;
}

function englishGroupedMatchingContainerSlot(q, allQuestions) {
  if (!isEnglishGroupedMatchingContainerQuestion(q, allQuestions)) return null;
  const qn = Number(q.questionNumber);
  if (qn === 1) return "1";
  if (qn === 11) return "11";
  return null;
}

function englishNestedAnswerMeta(question) {
  if (!question || normalizeSubjectSlug(question.subject) !== "english") return null;
  const qn = Number(question.questionNumber);
  const tk = Number(question.task);
  if (tk === 1 && qn >= 2 && qn <= 5) {
    return {
      rootCandidates: ["english_v2_1", "english_1"],
      slot: String(qn),
    };
  }
  if (tk === 3 && qn >= 12 && qn <= 16) {
    return {
      rootCandidates: ["english_v2_11", "english_11"],
      slot: String(qn),
    };
  }
  return null;
}

function resolveQuestionAnswer(question, answersObj, questionIdSet) {
  if (!question || !answersObj || typeof answersObj !== "object") return undefined;
  const direct = answersObj[question.id];
  if (direct !== undefined) return direct;

  const nested = englishNestedAnswerMeta(question);
  if (!nested) return direct;

  const rootId =
    nested.rootCandidates.find((id) => id && questionIdSet.has(String(id))) ||
    nested.rootCandidates.find((id) => id && answersObj[id] !== undefined) ||
    nested.rootCandidates[0];
  const rootAnswer = answersObj[rootId];
  if (!rootAnswer || typeof rootAnswer !== "object" || Array.isArray(rootAnswer)) return undefined;
  return rootAnswer[nested.slot];
}

/**
 * Канонічний тип для скорингу (після normalizeQuestion з фронту / сесії).
 */
function canonicalType(q) {
  const t = String(q.type || "").toLowerCase();
  if (t === "single" || t === "single_choice") return "single";
  if (t === "match" || t === "matching") return "matching";
  if (t === "open" || t === "open_numeric" || t === "number") return "open";
  if (t === "multi_select" || t === "multiple") return "multi_select";
  if (t === "sequence") return "sequence";
  if (t === "cloze_matching" || t === "cloze") return "cloze_matching";
  if (t === "structured_open" || t === "group") return "structured_open";
  return t;
}

/** Пари left→right: по 1 балу за збіг. */
function scoreObjectPairs(user, correctObj) {
  const c = normalizeMatchingCorrect(correctObj);
  if (!c || typeof c !== "object") return { points: 0, maxPoints: 0 };
  const keys = Object.keys(c).sort((a, b) => Number(a) - Number(b));
  const maxPoints = keys.length;
  if (maxPoints === 0) return { points: 0, maxPoints: 0 };
  if (!isNonEmptyAnswer(user) || typeof user !== "object" || user === null || Array.isArray(user)) {
    return { points: 0, maxPoints };
  }
  let points = 0;
  for (const k of keys) {
    if (normalizeText(user[k]) === normalizeText(c[k])) points += 1;
  }
  return { points, maxPoints };
}

/** multi_select: до 1 бала за кожну правильну позицію (перетин без подвійного рахунку). */
function scoreMultiSelect(user, correct) {
  if (!Array.isArray(correct) || correct.length === 0) return { points: 0, maxPoints: 0 };
  const maxPoints = correct.length;
  if (!Array.isArray(user)) return { points: 0, maxPoints };
  const need = new Set(correct.map((x) => normalizeText(x)));
  const used = new Set();
  let points = 0;
  for (const v of user) {
    const s = normalizeText(v);
    if (need.has(s) && !used.has(s)) {
      points += 1;
      used.add(s);
    }
  }
  return { points: Math.min(points, maxPoints), maxPoints };
}

/** sequence (3 елементи): повністю 3; перший і останній 2; один крайній 1; інакше 0. */
function scoreSequence(user, correct) {
  const maxPoints = Array.isArray(correct) && correct.length > 0 ? correct.length : 3;
  if (!Array.isArray(correct) || correct.length === 0) return { points: 0, maxPoints: 0 };
  if (!isNonEmptyAnswer(user) || !Array.isArray(user) || user.length !== correct.length) {
    return { points: 0, maxPoints: correct.length };
  }
  if (arraysEqualOrdered(user, correct)) return { points: maxPoints, maxPoints };

  if (correct.length === 3) {
    const first = String(user[0]) === String(correct[0]);
    const last = String(user[2]) === String(correct[2]);
    if (first && last) return { points: 2, maxPoints: 3 };
    if (first !== last) return { points: 1, maxPoints: 3 };
  }
  return { points: 0, maxPoints: correct.length };
}

function questionMaxPointsMeta(question) {
  if (!question || typeof question !== "object") return null;
  const scoring = question.scoring && typeof question.scoring === "object" ? question.scoring : null;
  const candidates = [
    question.maxPoints,
    question.points,
    question.weight,
    scoring && scoring.maxPoints,
    scoring && scoring.points,
    scoring && scoring.weight,
  ];
  for (const candidate of candidates) {
    const n = Number(candidate);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function applyCap(points, maxPoints) {
  const p = Number(points) || 0;
  const m = Number(maxPoints) || 0;
  if (m <= 0) return { points: 0, maxPoints: 0 };
  return { points: Math.max(0, Math.min(p, m)), maxPoints: m };
}

/**
 * Повертає { points, maxPoints, fullyCorrect }.
 * Бали нараховуються за реальну кількість правильних елементів відповіді.
 */
function scoreQuestion(question, answer) {
  const correct = getCorrect(question);
  const t = canonicalType(question);
  const answered = isNonEmptyAnswer(answer);
  const hist = normalizeSubjectSlug(question.subject) === "history";
  const maxFromMeta = questionMaxPointsMeta(question);

  if (t === "single") {
    const maxPoints = maxFromMeta ?? 1;
    if (!answered) return { points: 0, maxPoints, fullyCorrect: false };
    const ok = hist
      ? historySingleChoiceEqual(answer, correct)
      : normalizeText(answer) === normalizeText(correct);
    return { points: ok ? maxPoints : 0, maxPoints, fullyCorrect: ok };
  }

  if (t === "open") {
    const maxPoints = maxFromMeta ?? 1;
    if (!answered) return { points: 0, maxPoints, fullyCorrect: false };
    const ok = hist
      ? openAnswersEquivalent(normalizeHistoryString(answer), normalizeHistoryString(correct))
      : openAnswersEquivalent(answer, correct);
    return { points: ok ? maxPoints : 0, maxPoints, fullyCorrect: ok };
  }

  if (t === "matching") {
    const corrObj = normalizeMatchingCorrect(correct);
    const userForPairs =
      hist && typeof answer === "object" && answer !== null && !Array.isArray(answer)
        ? normalizeHistoryMatchObject(answer)
        : answer;
    const correctForPairs =
      hist && corrObj && typeof corrObj === "object" && !Array.isArray(corrObj)
        ? normalizeHistoryMatchObject(corrObj)
        : corrObj;
    const { points: rawPoints, maxPoints: rawMax } = scoreObjectPairs(userForPairs, correctForPairs);
    const normalized = applyCap(rawPoints, maxFromMeta ?? rawMax);
    const fullyCorrect = normalized.maxPoints > 0 && normalized.points === normalized.maxPoints;
    return {
      points: normalized.points,
      maxPoints: normalized.maxPoints,
      fullyCorrect,
    };
  }

  if (t === "cloze_matching") {
    const corr = correct;
    if (corr !== null && typeof corr === "object" && !Array.isArray(corr)) {
      const userForPairs =
        hist && typeof answer === "object" && answer !== null && !Array.isArray(answer)
          ? normalizeHistoryMatchObject(answer)
          : answer;
      const correctForPairs = hist ? normalizeHistoryMatchObject(corr) : corr;
      const { points: rawPoints, maxPoints: rawMax } = scoreObjectPairs(userForPairs, correctForPairs);
      const normalized = applyCap(rawPoints, maxFromMeta ?? rawMax);
      const fullyCorrect = normalized.maxPoints > 0 && normalized.points === normalized.maxPoints;
      return {
        points: normalized.points,
        maxPoints: normalized.maxPoints,
        fullyCorrect,
      };
    }
    const maxPoints = maxFromMeta ?? 1;
    if (!answered) return { points: 0, maxPoints, fullyCorrect: false };
    const ok = hist
      ? normalizeHistoryString(answer) === normalizeHistoryString(correct)
      : normalizeText(answer) === normalizeText(correct);
    return { points: ok ? maxPoints : 0, maxPoints, fullyCorrect: ok };
  }

  if (t === "structured_open") {
    const userForPairs =
      hist && typeof answer === "object" && answer !== null && !Array.isArray(answer)
        ? normalizeHistoryMatchObject(answer)
        : answer;
    const corrObj =
      hist && correct && typeof correct === "object" && !Array.isArray(correct)
        ? normalizeHistoryMatchObject(correct)
        : correct;
    const { points: rawPoints, maxPoints: rawMax } = scoreObjectPairs(userForPairs, corrObj);
    const normalized = applyCap(rawPoints, maxFromMeta ?? rawMax);
    const fullyCorrect = normalized.maxPoints > 0 && normalized.points === normalized.maxPoints;
    return {
      points: normalized.points,
      maxPoints: normalized.maxPoints,
      fullyCorrect,
    };
  }

  if (t === "multi_select") {
    const userMs = hist && Array.isArray(answer) ? answer.map((x) => normalizeHistoryString(x)) : answer;
    const corrMs =
      hist && Array.isArray(correct) ? correct.map((x) => normalizeHistoryString(x)) : correct;
    const { points: rawPoints, maxPoints: rawMax } = scoreMultiSelect(userMs, corrMs);
    const normalized = applyCap(rawPoints, maxFromMeta ?? rawMax);
    const fullyCorrect = normalized.maxPoints > 0 && normalized.points === normalized.maxPoints;
    return {
      points: normalized.points,
      maxPoints: normalized.maxPoints,
      fullyCorrect,
    };
  }

  if (t === "sequence") {
    const userSeq =
      hist && Array.isArray(answer)
        ? answer.map((x) => (typeof x === "string" ? normalizeHistoryString(x) : x))
        : answer;
    const corrSeq =
      hist && Array.isArray(correct)
        ? correct.map((x) => (typeof x === "string" ? normalizeHistoryString(x) : x))
        : correct;
    const { points: rawPoints, maxPoints: rawMax } = scoreSequence(userSeq, corrSeq);
    const normalized = applyCap(rawPoints, maxFromMeta ?? rawMax);
    const fullyCorrect = normalized.maxPoints > 0 && normalized.points === normalized.maxPoints;
    return {
      points: normalized.points,
      maxPoints: normalized.maxPoints,
      fullyCorrect,
    };
  }

  const maxPoints = maxFromMeta ?? 1;
  if (!answered) return { points: 0, maxPoints, fullyCorrect: false };
  const ok = hist
    ? normalizeHistoryString(answer) === normalizeHistoryString(correct)
    : normalizeText(answer) === normalizeText(correct);
  return { points: ok ? maxPoints : 0, maxPoints, fullyCorrect: ok };
}

async function scoreWholeTest(session, answers) {
  const questions = Array.isArray(session?.questions) ? session.questions : [];
  const answersObj = answers && typeof answers === "object" ? answers : {};
  const questionIdSet = new Set(questions.map((q) => String(q && q.id)));

  const scores = {};
  const maxScores = {};
  const percentages = {};
  const details = [];

  let totalScore = 0;
  let maxScore = 0;
  let correctCount = 0;

  const scorableQuestions = questions.filter((q) => !isEnglishContainerQuestion(q));

  scorableQuestions.forEach((q) => {
    const slug = normalizeSubjectSlug(q.subject);
    if (!slug) return;

    const answer = resolveQuestionAnswer(q, answersObj, questionIdSet);
    const correct = getCorrect(q);
    const groupedSlot = englishGroupedMatchingContainerSlot(q, questions);
    let points;
    let maxPoints;
    let fullyCorrect;
    if (groupedSlot) {
      const correctObj = getCorrect(q);
      const userObj =
        answer && typeof answer === "object" && !Array.isArray(answer) ? answer : {};
      const corrObj =
        correctObj && typeof correctObj === "object" && !Array.isArray(correctObj) ? correctObj : {};
      const ok = normalizeText(userObj[groupedSlot]) === normalizeText(corrObj[groupedSlot]);
      points = ok ? 1 : 0;
      maxPoints = 1;
      fullyCorrect = ok;
    } else {
      const scored = scoreQuestion(q, answer);
      points = scored.points;
      maxPoints = scored.maxPoints;
      fullyCorrect = scored.fullyCorrect;
    }

    if (scores[slug] == null) scores[slug] = 0;
    if (maxScores[slug] == null) maxScores[slug] = 0;

    scores[slug] += points;
    maxScores[slug] += maxPoints;
    totalScore += points;
    maxScore += maxPoints;
    if (fullyCorrect) correctCount += 1;

    details.push({
      questionId: q.id,
      questionNumber: Number(q.questionNumber) || null,
      subject: slug,
      type: canonicalType(q),
      answered: isNonEmptyAnswer(answer),
      answer,
      correct,
      points,
      maxPoints,
      fullyCorrect,
    });
  });

  Object.keys(maxScores).forEach((slug) => {
    if (SUBJECT_MAX_CAPS[slug] != null) {
      const fixedMax = Number(SUBJECT_MAX_CAPS[slug]) || 0;
      maxScores[slug] = fixedMax;
      scores[slug] = Math.min(Number(scores[slug] || 0), fixedMax);
    }
  });

  Object.keys(maxScores).forEach((slug) => {
    const m = maxScores[slug];
    const s = scores[slug] || 0;
    percentages[slug] = m > 0 ? Math.round((s / m) * 10000) / 100 : 0;
  });

  totalScore = Object.values(scores).reduce((sum, val) => sum + (Number(val) || 0), 0);
  maxScore = Object.values(maxScores).reduce((sum, val) => sum + (Number(val) || 0), 0);
  const percentage = maxScore > 0 ? Math.round((totalScore / maxScore) * 10000) / 100 : 0;

  const scoringBreakdown = {
    totalQuestions: scorableQuestions.length,
    correctCount,
    correctQuestions: correctCount,
    totalScore,
    maxScore,
    percentage,
    percentages,
    byQuestion: details,
  };

  if (process.env.NMT_SCORE_DEBUG === "1") {
    details.forEach((row) => {
      console.log(
        `[SCORE DEBUG] #${row.questionNumber ?? "?"} ${row.questionId} | type=${row.type} | answer=${JSON.stringify(
          row.answer
        )} | correct=${JSON.stringify(row.correct)} | points=${row.points}/${row.maxPoints}`
      );
    });
  }

  return {
    scores,
    maxScores,
    percentages,
    totalScore,
    maxScore,
    percentage,
    scoringBreakdown,
  };
}

module.exports = { scoreWholeTest, scoreQuestion };
