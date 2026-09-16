/**
 * Імпорт питань з data/question_bank/<file>.json у MongoDB (за замовчуванням variant: 1).
 * Файли variant 2: data/question_bank_variant2/<file>.json — імпорт з --variant=2.
 *
 * З каталогу nmt-backend:
 *   node scripts/importQuestions.js geography.json
 *   node scripts/importQuestions.js --variant=2 geography_variant_2.json
 *   node scripts/importQuestions.js physics.json chemistry.json
 *
 * Змінні: MONGODB_URI (або .env).
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const fs = require("fs");
const path = require("path");
const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

const BANK_DIR = path.join(__dirname, "../data/question_bank");
const BANK_VARIANT2_DIR = path.join(__dirname, "../data/question_bank_variant2");

function resolveBankPath(filename, variant) {
  const primary = path.join(BANK_DIR, filename);
  if (fs.existsSync(primary)) return primary;
  if (variant === 2) {
    const alt = path.join(BANK_VARIANT2_DIR, filename);
    if (fs.existsSync(alt)) return alt;
  }
  return primary;
}

async function importFile(filename, variant) {
  const filePath = resolveBankPath(filename, variant);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Файл не знайдено: ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, "utf8").trim();
  const list = JSON.parse(raw);
  if (!Array.isArray(list)) {
    throw new Error(`Очікувався масив питань у ${filename}`);
  }

  let n = 0;
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const doc = { ...item, variant };
    if (!doc.id || !doc.subject) {
      console.warn("[skip] запис без id або subject:", doc.questionNumber);
      continue;
    }
    if (typeof doc.source !== "object" || !doc.source.file) {
      doc.source = {
        file: filename,
        variant: String(doc.source?.variant || filename.replace(/\.json$/i, "")),
      };
    }

    await Question.findOneAndUpdate(
      { id: doc.id, subject: doc.subject, variant },
      { $set: doc },
      { upsert: true, runValidators: true }
    );
    n += 1;
    console.log(`[import] OK ${doc.id} №${doc.questionNumber}`);
  }
  console.log(`[import] ${filename}: ${n} питань`);
}

async function main() {
  const rawArgs = process.argv.slice(2).filter(Boolean);
  let variant = 1;
  const files = [];
  for (const a of rawArgs) {
    if (a.startsWith("--variant=")) {
      const v = Number(String(a.split("=")[1] || "").trim());
      variant = v === 2 ? 2 : 1;
    } else {
      files.push(a);
    }
  }
  if (files.length === 0) {
    console.error("Використання: node scripts/importQuestions.js [--variant=1|2] <файл.json> [файл2.json ...]");
    console.error("Приклад: node scripts/importQuestions.js geography.json");
    console.error("Приклад: node scripts/importQuestions.js --variant=2 geography_variant_2.json");
    process.exit(1);
  }

  await connectDB();
  try {
    for (const f of files) {
      await importFile(f, variant);
    }
  } finally {
    await disconnectDB();
  }
}

main().catch((e) => {
  console.error("[import] Помилка:", e.message || e);
  process.exit(1);
});
