const fs = require("fs");
const path = require("path");

const questionBankDir = path.join(__dirname, "../data/question_bank");

function readJsonFile(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

let cache = null;

/** Скидає кеш після змін у `data/question_bank/*.json` (інакше процес Node віддає застарілі тексти при merge з Mongo). */
function clearMergedQuestionBankCache() {
  cache = null;
}

/**
 * Reads all JSON files from data/question_bank/, merges into one array,
 * assigns ids `${fileStem}_${index}` (1-based within each file).
 */
function loadMergedQuestionBank() {
  if (cache) return cache;

  const merged = [];
  const bySubject = {};
  const fileStats = [];

  if (!fs.existsSync(questionBankDir)) {
    console.warn(`[question-bank] Каталог не знайдено: ${questionBankDir}`);
    cache = { questions: merged, bySubject, fileStats };
    return cache;
  }

  const files = fs
    .readdirSync(questionBankDir)
    .filter(
      (f) =>
        f.endsWith(".json") &&
        // Не зливати файли на кшталт geography_variant_2.json — id перезаписуються за ім’ям файлу
        !/_variant_\d+\.json$/i.test(f)
    )
    .sort();

  for (const file of files) {
    const stem = path.basename(file, ".json");
    const filePath = path.join(questionBankDir, file);
    const rawList = readJsonFile(filePath, []);
    const list = Array.isArray(rawList) ? rawList : [];

    fileStats.push({ file, stem, count: list.length });

    list.forEach((q, idx) => {
      const question = JSON.parse(JSON.stringify(q));
      question.id = `${stem}_${idx + 1}`;
      merged.push(question);

      const subject = question.subject || stem;
      bySubject[subject] = (bySubject[subject] || 0) + 1;
    });
  }

  console.log("[question-bank] Файли question_bank:");
  fileStats.forEach(({ file, count }) => {
    console.log(`[question-bank]   ${file}: ${count} питань`);
  });

  const subjectsLoaded = Object.keys(bySubject).sort();
  console.log("[question-bank] Предмети (за полем subject):", subjectsLoaded.join(", ") || "—");
  subjectsLoaded.forEach((sub) => {
    console.log(`[question-bank]   ${sub}: ${bySubject[sub]} питань`);
  });

  cache = { questions: merged, bySubject, fileStats };
  return cache;
}

function getMergedQuestions() {
  return loadMergedQuestionBank().questions;
}

module.exports = {
  loadMergedQuestionBank,
  getMergedQuestions,
  clearMergedQuestionBankCache,
};
