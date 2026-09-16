/**
 * Точкове оновлення полів questionText / htmlText (і за потреби options) для української мови
 * з JSON-банку — без масового апдейту колекції.
 *
 * Використання (з каталогу nmt-backend):
 *   node scripts/syncUkrLanguageQuestionFromJson.js --variant=2 --nums=21
 *   node scripts/syncUkrLanguageQuestionFromJson.js --variant=2 --nums=21,22,23,24,25
 *   node scripts/syncUkrLanguageQuestionFromJson.js --variant=1 --nums=21 --dry-run
 *
 * Змінні: MONGODB_URI (або .env поруч із server.js логікою — див. dotenv нижче).
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const fs = require("fs");
const path = require("path");
const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

const BANK = {
  1: path.join(__dirname, "../data/question_bank/ukr_language.json"),
  2: path.join(__dirname, "../data/question_bank_variant2/ukr_language_variant_2.json"),
};

function parseArgs() {
  const argv = process.argv.slice(2);
  const out = { variant: 2, nums: [], dryRun: false };
  for (const a of argv) {
    if (a === "--dry-run") out.dryRun = true;
    else if (a.startsWith("--variant=")) out.variant = Number(a.split("=")[1]) === 1 ? 1 : 2;
    else if (a.startsWith("--nums=")) {
      out.nums = a
        .split("=")[1]
        .split(",")
        .map((s) => Number(String(s).trim()))
        .filter((n) => Number.isFinite(n));
    }
  }
  return out;
}

function loadBank(variant) {
  const p = BANK[variant];
  if (!p || !fs.existsSync(p)) throw new Error(`Банк не знайдено: ${p}`);
  const arr = JSON.parse(fs.readFileSync(p, "utf8"));
  if (!Array.isArray(arr)) throw new Error("Очікувався масив питань у JSON");
  return arr;
}

function pickFromBank(list, questionNumber) {
  return list.find(
    (q) =>
      q &&
      String(q.subject || "") === "ukr_language" &&
      Number(q.questionNumber) === Number(questionNumber)
  );
}

async function main() {
  const { variant, nums, dryRun } = parseArgs();
  if (nums.length === 0) {
    console.error("Вкажіть --nums=21 або --nums=21,22,...");
    process.exit(1);
  }

  const bankList = loadBank(variant);
  await connectDB();

  for (const n of nums) {
    const src = pickFromBank(bankList, n);
    if (!src) {
      console.warn(`[skip] Немає ukr_language №${n} у банку variant ${variant}`);
      continue;
    }

    const filter = {
      subject: "ukr_language",
      variant,
      questionNumber: n,
    };

    let existing = await Question.findOne(filter).select("id htmlText questionText").lean();
    if (!existing) {
      existing = await Question.findOne({
        subject: "ukr_language",
        variant,
        id: { $in: [`ukr_language_${n}`, `ukr_language_v2_${n}`] },
      })
        .select("id htmlText questionText")
        .lean();
    }

    const set = {
      questionText: src.questionText,
    };
    if (typeof src.htmlText === "string" && src.htmlText.trim() !== "") {
      set.htmlText = src.htmlText.trim();
    }
    if (Array.isArray(src.options)) {
      set.options = src.options;
    }

    if (!existing) {
      console.warn(`[skip] У Mongo немає документа для №${n} variant ${variant} (ані за questionNumber, ані за id).`);
      continue;
    }

    console.log(`[${dryRun ? "dry-run" : "update"}] id=${existing.id} №${n} variant=${variant}`);
    if (dryRun) {
      console.log("  would set htmlText len:", set.htmlText ? set.htmlText.length : 0);
      continue;
    }

    await Question.updateOne({ _id: existing._id }, { $set: set }).exec();
    console.log("  OK");
  }

  await disconnectDB();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
