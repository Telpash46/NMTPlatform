const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");

function formatAnswer(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) return value.map((v) => String(v)).join(", ");
  if (typeof value === "object") {
    return Object.entries(value)
      .map(([k, v]) => `${k} -> ${v}`)
      .join(", ");
  }
  const text = String(value).trim();
  return text || "—";
}

function toObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value;
}

function byQuestionPoints(session) {
  const list = Array.isArray(session?.scoringBreakdown?.byQuestion)
    ? session.scoringBreakdown.byQuestion
    : [];
  return new Map(
    list.map((item) => [String(item?.questionId ?? ""), Number(item?.points ?? 0)])
  );
}

function buildRowsFromSession(session) {
  const questions = Array.isArray(session?.questions) ? session.questions : [];
  const answers = toObject(session?.answers);
  const pointsMap = byQuestionPoints(session);
  const surname = String(session?.adminReport?.surname || "").trim() || "—";
  const variant = Number(session?.variant) === 2 ? 2 : 1;

  if (questions.length === 0) {
    const adminAnswers = Array.isArray(session?.adminReport?.answers)
      ? session.adminReport.answers
      : [];
    return adminAnswers.map((item) => ({
      "Прізвище": surname,
      "Предмет": item?.subject || "—",
      "Варіант": variant,
      "Питання": item?.question || "—",
      "Відповідь учня": item?.userAnswer || "—",
      "Правильна відповідь": item?.correctAnswer || "—",
      "К-ть зарахованих балів": 0,
    }));
  }

  return questions.map((q) => {
    const questionId = String(q?.id ?? "");
    const userAnswer = answers[questionId];
    const correctAnswer =
      q?.correct !== undefined && q?.correct !== null ? q.correct : q?.correctAnswer;

    return {
      "Прізвище": surname,
      "Предмет": q?.subject || "—",
      "Варіант": variant,
      "Питання": q?.questionText || q?.question || "—",
      "Відповідь учня": formatAnswer(userAnswer),
      "Правильна відповідь": formatAnswer(correctAnswer),
      "К-ть зарахованих балів": pointsMap.get(questionId) || 0,
    };
  });
}

function main() {
  const inputPath = process.argv[2];
  const outputPathArg = process.argv[3];

  if (!inputPath) {
    console.error("Usage: node scripts/exportSessionsJsonToXlsx.js <input.json> [output.xlsx]");
    process.exit(1);
  }

  const outputPath =
    outputPathArg ||
    path.resolve(__dirname, "..", "..", "nmt-answers.xlsx");

  const raw = fs.readFileSync(inputPath, "utf8");
  const sessions = JSON.parse(raw);
  if (!Array.isArray(sessions)) {
    throw new Error("Expected top-level JSON array of sessions.");
  }

  const rows = sessions.flatMap((session) => buildRowsFromSession(session));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, "Відповіді");
  XLSX.writeFile(wb, outputPath);

  console.log(`Rows exported: ${rows.length}`);
  console.log(`File written: ${outputPath}`);
}

main();
