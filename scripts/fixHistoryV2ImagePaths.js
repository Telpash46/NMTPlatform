/**
 * Точкове оновлення лише imagePath для історії variant 2 за data/question_bank_variant2/history_variant_2.json.
 *
 * У Mongo id може бути history_v2_N (імпорт), у JSON — history_N; тому пошук за
 * subject + variant + questionNumber, щоб не робити blind overwrite по неправильному id.
 *
 * Запуск з nmt-backend:
 *   node scripts/fixHistoryV2ImagePaths.js --dry-run
 *   node scripts/fixHistoryV2ImagePaths.js
 *
 * MONGODB_URI за замовчуванням mongodb://127.0.0.1:27017/nmt_platform
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const fs = require("fs");
const path = require("path");
const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

const HISTORY_V2_PATH = path.join(__dirname, "../data/question_bank_variant2/history_variant_2.json");

function readHistoryBank() {
  const raw = fs.readFileSync(HISTORY_V2_PATH, "utf8");
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr)) return [];
  return arr.filter(
    (q) =>
      q &&
      q.subject === "history" &&
      typeof q.imagePath === "string" &&
      q.imagePath.trim() !== ""
  );
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const rows = readHistoryBank();

  await connectDB();

  console.log(
    dryRun ? "[fixHistoryV2ImagePaths] DRY-RUN (зміни не записуються)\n" : "[fixHistoryV2ImagePaths] APPLY\n"
  );
  console.log("Оновлення тільки imagePath (фільтр: subject history, variant 2, questionNumber з JSON):\n");

  let updated = 0;
  let skipped = 0;

  for (const bank of rows) {
    const want = String(bank.imagePath).trim();
    const qn = Number(bank.questionNumber);
    if (!Number.isFinite(qn)) {
      console.log(`SKIP bank id=${bank.id}: некоректний questionNumber`);
      skipped++;
      continue;
    }

    const filter = { subject: "history", variant: 2, questionNumber: qn };

    const doc = await Question.findOne(filter).select("id questionNumber imagePath variant subject").lean();

    if (!doc) {
      console.log(`SKIP (немає документа за ${JSON.stringify(filter)}), bank id=${bank.id}`);
      skipped++;
      continue;
    }

    const oldPath = doc.imagePath != null ? String(doc.imagePath) : null;
    console.log(
      `id=${doc.id} questionNumber=${doc.questionNumber} subject=${doc.subject} variant=${doc.variant}`
    );
    console.log(`  bank ref id (JSON): ${bank.id}`);
    console.log(`  old imagePath: ${oldPath === null ? "(null)" : JSON.stringify(oldPath)}`);
    console.log(`  new imagePath: ${JSON.stringify(want)}`);

    if (oldPath === want) {
      console.log(`  -> без змін\n`);
      skipped++;
      continue;
    }

    if (!dryRun) {
      const res = await Question.updateOne(
        { _id: doc._id },
        { $set: { imagePath: want } }
      );
      console.log(`  -> matched ${res.matchedCount}, modified ${res.modifiedCount}\n`);
      if (res.matchedCount) updated++;
    } else {
      console.log(`  -> [dry-run] updateOne({ _id }, { $set: { imagePath } })\n`);
    }
  }

  console.log(`Готово. Оновлень (modified): ${dryRun ? "N/A (dry-run)" : updated}, пропусків/без змін: ${skipped}`);

  await disconnectDB();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
