/**
 * Імпорт ./data/results_admin.json у колекцію sessions.
 * Запуск з каталогу nmt-backend: node scripts/importAdminResults.js
 */

const fs = require("fs");
const path = require("path");
const { connectDB, disconnectDB } = require("../config/db");
const { seedSubjectsFromStructure } = require("../helpers/seedSubjectsFromStructure");
const { seedUsersFromJson } = require("../helpers/seedUsersFromJson");
const Session = require("../models/Session");
const User = require("../models/User");
const Subject = require("../models/Subject");
const { normalizeSubjectSlug } = require("../helpers/subjectSlugs");

const RESULTS_PATH = path.join(__dirname, "../data/results_admin.json");
const STRUCTURE_PATH = path.join(__dirname, "../data/test_structure.json");

function readJson(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function resolveElectiveSubjectName(subjectResults, structure) {
  const electives = Array.isArray(structure.block2Electives)
    ? structure.block2Electives
    : [];
  const block1 = Array.isArray(structure.block1) ? structure.block1 : [];
  const block2Req = Array.isArray(structure.block2Required)
    ? structure.block2Required
    : [];
  const keys = Object.keys(subjectResults || {});

  for (const electiveSlug of electives) {
    for (const k of keys) {
      if (normalizeSubjectSlug(k) === electiveSlug) return electiveSlug;
    }
  }

  for (const k of keys) {
    const kSlug = normalizeSubjectSlug(k);
    if (!block1.includes(kSlug) && !block2Req.includes(kSlug)) {
      return kSlug;
    }
  }

  return electives[0] || null;
}

async function importAdminResults() {
  await connectDB();
  await seedUsersFromJson();
  await seedSubjectsFromStructure();

  if (!fs.existsSync(RESULTS_PATH)) {
    console.error("Файл не знайдено:", RESULTS_PATH);
    await disconnectDB();
    process.exit(1);
  }

  const raw = fs.readFileSync(RESULTS_PATH, "utf8").trim();
  if (!raw) {
    console.log("Файл порожній, нічого імпортувати.");
    await disconnectDB();
    return;
  }

  const list = JSON.parse(raw);
  if (!Array.isArray(list)) {
    console.error("Очікувався масив записів у results_admin.json");
    await disconnectDB();
    process.exit(1);
  }

  const structure = readJson(STRUCTURE_PATH, {});

  let created = 0;
  let skipped = 0;

  for (const entry of list) {
    const legacySessionId = entry.sessionId;

    const already = await Session.findOne({
      "importMeta.legacySessionId": legacySessionId,
      "importMeta.source": "results_admin.json",
    }).lean();

    if (already) {
      skipped++;
      continue;
    }

    let user = null;
    if (entry.userId !== undefined && entry.userId !== null) {
      user = await User.findOne({ legacyUserId: Number(entry.userId) }).lean();
    }
    if (!user) {
      user = await User.findOne({
        surname: String(entry.surname || "").trim(),
        name: String(entry.name || "").trim(),
        class: String(entry.class || "").trim(),
      }).lean();
    }

    if (!user) {
      console.warn(
        `[import] Пропуск sessionId=${legacySessionId}: користувача не знайдено (userId=${entry.userId})`
      );
      skipped++;
      continue;
    }

    const electiveName = resolveElectiveSubjectName(
      entry.subjectResults,
      structure
    );

    if (!electiveName) {
      console.warn(
        `[import] Пропуск sessionId=${legacySessionId}: не вдалося визначити предмет на вибір`
      );
      skipped++;
      continue;
    }

    const electiveDoc = await Subject.findOne({ name: electiveName.trim() }).lean();

    if (!electiveDoc) {
      console.warn(
        `[import] Пропуск sessionId=${legacySessionId}: предмет "${electiveName}" відсутній у колекції Subject (запустіть seedSubjectsFromStructure)`
      );
      skipped++;
      continue;
    }

    const answers = new Map();
    (Array.isArray(entry.answers) ? entry.answers : []).forEach((row, i) => {
      answers.set(`admin_${i}`, String(row.userAnswer ?? ""));
    });

    const startedAt = entry.startedAt ? new Date(entry.startedAt) : new Date();
    const finishedAt = entry.finishedAt ? new Date(entry.finishedAt) : new Date();

    const adminReport = {
      sessionId: String(legacySessionId),
      userId: user._id.toString(),
      surname: entry.surname,
      name: entry.name,
      class: entry.class,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      subjectResults: entry.subjectResults || {},
      answers: Array.isArray(entry.answers) ? entry.answers : [],
    };

    await Session.create({
      userId: user._id,
      electiveSubjectId: electiveDoc._id,
      status: "finished",
      startedAt,
      finishedAt,
      currentBlock: 2,
      answers,
      questions: [],
      subjectResults: entry.subjectResults || {},
      adminReport,
      importMeta: {
        legacySessionId,
        source: "results_admin.json",
      },
    });

    created++;
  }

  console.log(`[import] Готово. Створено: ${created}, пропущено: ${skipped}`);
  await disconnectDB();
}

importAdminResults().catch((err) => {
  console.error(err);
  process.exit(1);
});
