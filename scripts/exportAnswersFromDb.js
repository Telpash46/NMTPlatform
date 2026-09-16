const path = require("path");
const mongoose = require("mongoose");
const XLSX = require("xlsx");
const dotenv = require("dotenv");

dotenv.config({ path: path.join(__dirname, "..", ".env") });

const Session = require("../models/Session");
const User = require("../models/User");
const { scoreWholeTest } = require("../services/scoringService");
const { subjectSlugToDisplay } = require("../helpers/subjectSlugs");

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

function getAnswersObject(session) {
  const raw = session?.answers;
  if (!raw) return {};
  if (raw instanceof Map) {
    return Object.fromEntries([...raw.entries()].map(([k, v]) => [k, parseStoredAnswer(v)]));
  }
  if (typeof raw === "object") {
    const out = {};
    Object.entries(raw).forEach(([k, v]) => {
      out[k] = parseStoredAnswer(v);
    });
    return out;
  }
  return {};
}

function formatAnswer(value) {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return value.map((v) => String(v)).join(", ");
  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return "—";
    return entries.map(([k, v]) => `${k} -> ${v}`).join(", ");
  }
  const text = String(value).trim();
  return text || "—";
}

async function main() {
  const outputPath =
    process.argv[2] || path.resolve(__dirname, "..", "..", "nmt-answers.xlsx");
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is missing in .env");
  }

  await mongoose.connect(uri);

  const sessions = await Session.find({
    answers: { $exists: true, $ne: null },
  })
    .select("userId variant questions answers status isFinished")
    .lean();

  const userIds = [...new Set(sessions.map((s) => String(s.userId || "")).filter(Boolean))];
  const users = await User.find({ _id: { $in: userIds } })
    .select("surname name class login")
    .lean();
  const userById = new Map(users.map((u) => [String(u._id), u]));

  const rows = [];
  for (const session of sessions) {
    const user = userById.get(String(session.userId || ""));
    const answersObj = getAnswersObject(session);
    if (Object.keys(answersObj).length === 0) continue;

    const scoring = await scoreWholeTest(session, answersObj);
    const byQuestion = Array.isArray(scoring?.scoringBreakdown?.byQuestion)
      ? scoring.scoringBreakdown.byQuestion
      : [];
    const questionById = new Map(
      (Array.isArray(session.questions) ? session.questions : [])
        .filter((q) => q && q.id != null)
        .map((q) => [String(q.id), q])
    );

    for (const item of byQuestion) {
      const questionId = String(item?.questionId || "");
      const q = questionById.get(questionId);
      rows.push({
        "Прізвище": String(user?.surname || "").trim() || "—",
        "Ім'я": String(user?.name || "").trim() || "—",
        "Клас": String(user?.class || "").trim() || "—",
        "Логін": String(user?.login || "").trim() || "—",
        "Предмет": subjectSlugToDisplay(item?.subject || q?.subject || ""),
        "Варіант": Number(session?.variant) === 2 ? 2 : 1,
        "Питання": String(q?.questionText || q?.question || "").trim() || "—",
        "Відповідь учня": formatAnswer(item?.answer),
        "Правильна відповідь": formatAnswer(item?.correct),
        "К-ть зарахованих балів": Number(item?.points || 0),
      });
    }
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, "Відповіді учнів");
  XLSX.writeFile(wb, outputPath);

  await mongoose.disconnect();
  console.log(`Rows exported: ${rows.length}`);
  console.log(`File written: ${outputPath}`);
}

main().catch(async (err) => {
  console.error(err);
  try {
    await mongoose.disconnect();
  } catch {}
  process.exit(1);
});
