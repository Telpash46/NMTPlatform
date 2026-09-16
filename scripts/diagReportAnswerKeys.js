/**
 * Діагностика ключів відповідей (MongoDB questions): лише читання, без змін даних.
 * Запуск з nmt-backend: node scripts/diagReportAnswerKeys.js
 * Змінні: MONGODB_URI (або .env)
 */
require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

const SUBJECT_ORDER = [
  "ukr_language",
  "math",
  "history",
  "english",
  "physics",
  "chemistry",
  "ukr_literature",
];

function sortNumKeys(obj) {
  return Object.keys(obj).sort((a, b) => Number(a) - Number(b));
}

/** Компактний рядок для виводу та порівняння variant 1/2 */
function canonicalCorrectAnswer(q) {
  const t = q.type;
  const ca = q.correctAnswer;

  if (ca === undefined || ca === null) return null;

  if (t === "matching" && typeof ca === "object" && !Array.isArray(ca)) {
    return JSON.stringify(
      sortNumKeys(ca).reduce((acc, k) => {
        acc[k] = ca[k];
        return acc;
      }, {})
    );
  }

  if (t === "multi_select") {
    if (Array.isArray(ca)) return JSON.stringify([...ca].map(String).sort());
    return String(ca).trim();
  }

  if (t === "structured_open") {
    const subs = Array.isArray(q.subQuestions) ? q.subQuestions : [];
    if (subs.length) {
      const parts = subs.map((s) => {
        const k = s.key != null ? String(s.key) : "";
        const a =
          s.correctAnswer != null
            ? String(s.correctAnswer)
            : ca && typeof ca === "object" && !Array.isArray(ca) && ca[k] != null
              ? String(ca[k])
              : "";
        return [k, a];
      });
      return JSON.stringify(parts);
    }
    if (ca && typeof ca === "object" && !Array.isArray(ca)) {
      return JSON.stringify(
        sortNumKeys(ca).reduce((acc, k) => {
          acc[k] = ca[k];
          return acc;
        }, {})
      );
    }
  }

  if (t === "cloze_matching" && typeof ca === "object" && !Array.isArray(ca)) {
    return JSON.stringify(
      sortNumKeys(ca).reduce((acc, k) => {
        acc[k] = ca[k];
        return acc;
      }, {})
    );
  }

  if (t === "sequence") {
    if (Array.isArray(ca)) return JSON.stringify(ca);
    if (typeof ca === "string") return ca.trim();
    return JSON.stringify(ca);
  }

  if (typeof ca === "number") return String(ca);
  if (typeof ca === "string") return ca.trim();
  if (typeof ca === "object" && !Array.isArray(ca)) {
    return JSON.stringify(
      Object.keys(ca)
        .sort()
        .reduce((acc, k) => {
          acc[k] = ca[k];
          return acc;
        }, {})
    );
  }
  return JSON.stringify(ca);
}

/** Людський рядок для таблиці */
function displayCorrectAnswer(q) {
  const t = q.type;
  const ca = q.correctAnswer;

  if (t === "matching" && ca && typeof ca === "object" && !Array.isArray(ca)) {
    return sortNumKeys(ca)
      .map((row) => `${row}→${ca[row]}`)
      .join(" ");
  }

  if (t === "multi_select" && Array.isArray(ca)) {
    return [...ca].map(String).sort().join("");
  }

  if (t === "structured_open") {
    const subs = Array.isArray(q.subQuestions) ? q.subQuestions : [];
    if (subs.length) {
      return subs
        .map((s) => {
          const k = s.key != null ? String(s.key) : "";
          const ans =
            s.correctAnswer != null
              ? String(s.correctAnswer)
              : ca && typeof ca === "object" && ca[k] != null
                ? String(ca[k])
                : "—";
          return `${k}:${ans}`;
        })
        .join(" | ");
    }
  }

  if (t === "cloze_matching" && ca && typeof ca === "object" && !Array.isArray(ca)) {
    return sortNumKeys(ca)
      .map((k) => `${k}:${ca[k]}`)
      .join(" ");
  }

  if (ca === undefined || ca === null) return "—";
  if (typeof ca === "object" && !Array.isArray(ca)) {
    return sortNumKeys(ca)
      .map((k) => `${k}:${ca[k]}`)
      .join(" ");
  }
  if (Array.isArray(ca)) return ca.join(",");
  return String(ca);
}

function validateQuestion(q) {
  const issues = [];
  const t = q.type;
  const ca = q.correctAnswer;

  if (t === "structured_open") {
    const subs = Array.isArray(q.subQuestions) ? q.subQuestions : [];
    for (const s of subs) {
      const has =
        s.correctAnswer != null &&
        String(s.correctAnswer).trim() !== "";
      const hasTop =
        ca &&
        typeof ca === "object" &&
        !Array.isArray(ca) &&
        s.key != null &&
        ca[String(s.key)] != null &&
        String(ca[String(s.key)]).trim() !== "";
      if (!has && !hasTop) {
        issues.push(`підпитання ${s.key}: немає correctAnswer`);
      }
    }
    if (!subs.length && (ca == null || (typeof ca === "object" && !Object.keys(ca).length))) {
      issues.push("structured_open без subQuestions і без коректного correctAnswer");
    }
    return issues;
  }

  if (t === "matching") {
    if (!ca || typeof ca !== "object" || Array.isArray(ca) || !Object.keys(ca).length) {
      issues.push("matching: очікується непорожній об'єкт correctAnswer");
    }
    return issues;
  }

  if (t === "cloze_matching") {
    const okObject =
      ca && typeof ca === "object" && !Array.isArray(ca) && Object.keys(ca).length > 0;
    const okString = typeof ca === "string" && ca.trim() !== "";
    if (!okObject && !okString) {
      issues.push("cloze_matching: очікується рядок (один пропуск) або об'єкт {номер:літера}");
    }
    return issues;
  }

  if (t === "sequence") {
    if (ca == null || (Array.isArray(ca) && ca.length === 0) || (typeof ca === "string" && !ca.trim())) {
      issues.push("sequence: порожній correctAnswer");
    }
    return issues;
  }

  if (t === "single_choice" || t === "number" || t === "open_numeric" || t === "multi_select") {
    if (ca === undefined || ca === null) {
      issues.push("correctAnswer null/undefined");
      return issues;
    }
    if (t === "multi_select") {
      if (Array.isArray(ca)) {
        if (!ca.length) issues.push("multi_select: порожній масив");
      } else if (typeof ca === "string") {
        if (!ca.trim()) issues.push("multi_select: порожній рядок");
      } else {
        issues.push(`multi_select: неочікуваний тип ${typeof ca}`);
      }
      return issues;
    }
    if (typeof ca === "string" && !ca.trim()) issues.push("порожній рядок correctAnswer");
    return issues;
  }

  if (ca === undefined || ca === null) issues.push("correctAnswer null/undefined");
  return issues;
}

async function main() {
  await connectDB();
  const all = await Question.find({})
    .sort({ subject: 1, variant: 1, questionNumber: 1 })
    .lean();

  const bySubject = new Map();
  for (const s of SUBJECT_ORDER) bySubject.set(s, { 1: [], 2: [] });
  for (const q of all) {
    const sub = q.subject;
    const v = q.variant === 2 ? 2 : 1;
    if (!bySubject.has(sub)) bySubject.set(sub, { 1: [], 2: [] });
    bySubject.get(sub)[v].push(q);
  }

  const lines = [];
  const problems = [];
  const dupCheck = new Map();

  for (const sub of SUBJECT_ORDER) {
    const bucket = bySubject.get(sub);
    if (!bucket) continue;

    for (const v of [1, 2]) {
      const list = bucket[v] || [];
      lines.push("");
      lines.push(`${sub} variant ${v} (${list.length} питань)`);
      lines.push("-".repeat(48));

      for (const q of list) {
        const num = q.questionNumber;
        const id = q.id;
        const disp = displayCorrectAnswer(q);
        lines.push(`${num}\t(id ${id})\t${disp}`);

        const dk = `${sub}:${v}:${num}`;
        if (dupCheck.has(dk)) {
          problems.push({ kind: "duplicate", subject: sub, variant: v, questionNumber: num, ids: [dupCheck.get(dk), id] });
        } else {
          dupCheck.set(dk, id);
        }

        const iss = validateQuestion(q);
        for (const msg of iss) {
          problems.push({
            kind: "invalid_key",
            subject: sub,
            variant: v,
            questionNumber: num,
            id,
            type: q.type,
            message: msg,
          });
        }
      }
    }

    // variant consistency
    const a = bucket[1] || [];
    const b = bucket[2] || [];
    const mapB = new Map(b.map((q) => [q.questionNumber, q]));
    for (const q1 of a) {
      const q2 = mapB.get(q1.questionNumber);
      if (!q2) {
        problems.push({
          kind: "variant_pair_missing",
          subject: sub,
          questionNumber: q1.questionNumber,
          message: "є у variant 1, немає у variant 2",
        });
        continue;
      }
      const c1 = canonicalCorrectAnswer(q1);
      const c2 = canonicalCorrectAnswer(q2);
      if (c1 !== c2) {
        problems.push({
          kind: "variant_mismatch",
          subject: sub,
          questionNumber: q1.questionNumber,
          variant1: `${displayCorrectAnswer(q1)} (id ${q1.id})`,
          variant2: `${displayCorrectAnswer(q2)} (id ${q2.id})`,
        });
      }
    }
    for (const q2 of b) {
      if (!a.some((x) => x.questionNumber === q2.questionNumber)) {
        problems.push({
          kind: "variant_pair_missing",
          subject: sub,
          questionNumber: q2.questionNumber,
          message: "є у variant 2, немає у variant 1",
        });
      }
    }
  }

  await disconnectDB();

  console.log(lines.join("\n"));
  console.log("\n\n========== ПІДСУМОК ПРОБЛЕМ ==========\n");
  if (problems.length === 0) {
    console.log("Проблем не виявлено (дублікатів номерів, порожніх ключів у перевірених типах, розбіжностей v1/v2).");
  } else {
    console.log(JSON.stringify(problems, null, 2));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
