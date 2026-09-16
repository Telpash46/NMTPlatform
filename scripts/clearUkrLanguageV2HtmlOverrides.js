/**
 * Скидає застарілий `htmlText` і `options[].html` у питань української мови (variant 2),
 * щоб при getQuestions злиття з банком знову підставляло актуальний HTML з
 * `data/question_bank_variant2/ukr_language_variant_2.json`.
 *
 * Безпека (за замовчуванням нічого не записує):
 *   cd nmt-backend && node scripts/clearUkrLanguageV2HtmlOverrides.js
 *     → лише звіт (dry-run): скільки документів, які поля непорожні.
 *
 * Застосування (потрібні обидва прапорці):
 *   node scripts/clearUkrLanguageV2HtmlOverrides.js --apply --confirm
 *     → перед оновленням зберігає JSON-бекап у scripts/backups/, потім очищає поля.
 *
 * Змінні середовища: як у сервера (MONGODB_URI у `.env`).
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const fs = require("fs");
const path = require("path");

const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

/** Лише ці id; інші предмети та variant 1 не чіпаються. */
const TARGET_IDS = [
  "ukr_language_1",
  "ukr_language_2",
  "ukr_language_6",
  "ukr_language_7",
  "ukr_language_9",
  "ukr_language_12",
  "ukr_language_14",
];

const BASE_FILTER = {
  subject: "ukr_language",
  variant: 2,
  id: { $in: TARGET_IDS },
};

function parseArgs() {
  const argv = process.argv.slice(2);
  return {
    apply: argv.includes("--apply"),
    confirm: argv.includes("--confirm"),
  };
}

function summarizeDoc(doc) {
  const htmlTextLen =
    typeof doc.htmlText === "string" && doc.htmlText.trim() !== ""
      ? doc.htmlText.length
      : 0;
  const optionHtmlIndexes = [];
  if (Array.isArray(doc.options)) {
    doc.options.forEach((o, i) => {
      if (o && typeof o.html === "string" && o.html.trim() !== "") {
        optionHtmlIndexes.push(i);
      }
    });
  }
  return { id: doc.id, htmlTextLen, optionHtmlIndexes };
}

async function writeBackup(docsLean) {
  const dir = path.join(__dirname, "backups");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `ukr_language_v2_html_before_${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(docsLean, null, 2), "utf8");
  return file;
}

/**
 * Точковий $unset по кореню та options[i].html — без перезапису всього масиву варіантів.
 */
async function clearFieldsOnDocument(doc) {
  const unset = {};
  if (doc.htmlText != null && String(doc.htmlText).trim() !== "") {
    unset.htmlText = "";
  }
  if (Array.isArray(doc.options)) {
    doc.options.forEach((opt, i) => {
      if (opt && opt.html != null && String(opt.html).trim() !== "") {
        unset[`options.${i}.html`] = "";
      }
    });
  }
  if (Object.keys(unset).length === 0) return false;
  const r = await Question.collection.updateOne({ _id: doc._id }, { $unset: unset });
  return r.modifiedCount > 0 || r.matchedCount > 0;
}

async function main() {
  const { apply, confirm } = parseArgs();

  await connectDB();

  const found = await Question.find(BASE_FILTER).sort({ questionNumber: 1 }).lean();
  const foundIds = new Set(found.map((d) => d.id));
  const missing = TARGET_IDS.filter((id) => !foundIds.has(id));

  console.log("[clearUkrLanguageV2HtmlOverrides] Фільтр:", JSON.stringify(BASE_FILTER));
  console.log("[clearUkrLanguageV2HtmlOverrides] Знайдено документів:", found.length);
  if (missing.length) {
    console.log("[clearUkrLanguageV2HtmlOverrides] Не знайдено в БД (пропуск):", missing.join(", "));
  }

  const summary = found.map(summarizeDoc);
  console.log("[clearUkrLanguageV2HtmlOverrides] Зміст полів до змін:");
  summary.forEach((s) => {
    console.log(
      `  ${s.id}: htmlText ~${s.htmlTextLen} симв.; options[].html у позиціях: [${s.optionHtmlIndexes.join(", ") || "—"}]`
    );
  });

  const needsWork = summary.some((s) => s.htmlTextLen > 0 || s.optionHtmlIndexes.length > 0);
  if (!needsWork) {
    console.log("[clearUkrLanguageV2HtmlOverrides] Оновлення не потрібне (поля вже порожні або документів немає).");
    await disconnectDB();
    process.exit(0);
  }

  if (!apply) {
    console.log(
      "\n[clearUkrLanguageV2HtmlOverrides] DRY-RUN: для запису запустіть з --apply --confirm\n"
    );
    await disconnectDB();
    process.exit(0);
  }

  if (!confirm) {
    console.error(
      "[clearUkrLanguageV2HtmlOverrides] Відмова: для запису потрібні обидва прапорці: --apply --confirm"
    );
    await disconnectDB();
    process.exit(1);
  }

  const backupPath = await writeBackup(found);
  console.log("[clearUkrLanguageV2HtmlOverrides] Бекап збережено:", backupPath);

  const mongooseDocs = await Question.find(BASE_FILTER).sort({ questionNumber: 1 });
  let touched = 0;
  for (const doc of mongooseDocs) {
    const ok = await clearFieldsOnDocument(doc);
    if (ok) touched += 1;
  }

  console.log("[clearUkrLanguageV2HtmlOverrides] Оновлено документів (collection.updateOne):", touched);
  await disconnectDB();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
