/**
 * Генерує Markdown-звіт із кількістю питань у MongoDB по кожному предмету і варіанту.
 *
 * Запуск:
 *   node scripts/generateQuestionStatsByVariantReport.js
 *
 * Опції:
 *   --all      Враховувати всі питання (не лише isActive: true)
 *   --out=...  Шлях до output-файлу (за замовчуванням: question_stats_by_variant_report.md)
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const fs = require("fs");
const path = require("path");
const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

function parseArgs(argv) {
  const args = argv.slice(2);
  const includeAll = args.includes("--all");
  const outArg = args.find((a) => a.startsWith("--out="));
  const outPath = outArg ? String(outArg.split("=")[1] || "").trim() : "";
  return { includeAll, outPath };
}

function subjectLabel(slug) {
  const map = {
    ukr_language: "Українська мова",
    math: "Математика",
    history: "Історія України",
    english: "Англійська мова",
    physics: "Фізика",
    chemistry: "Хімія",
    ukr_literature: "Українська література",
    geography: "Географія",
    biology: "Біологія",
  };
  return map[slug] || slug;
}

function buildMarkdown(rows, total, includeAll) {
  const createdAt = new Date().toLocaleString("uk-UA");
  const status = includeAll ? "усі питання" : "лише активні питання (`isActive: true`)";

  const lines = [];
  lines.push("# Звіт по кількості питань (предмет + варіант)");
  lines.push("");
  lines.push(`- Дата генерації: **${createdAt}**`);
  lines.push(`- Критерій вибірки: **${status}**`);
  lines.push(`- Загальна кількість: **${total}**`);
  lines.push("");
  lines.push("| Предмет | Варіант | Кількість |");
  lines.push("|---|---:|---:|");
  rows.forEach((r) => {
    lines.push(`| ${subjectLabel(r._id.subject)} | ${r._id.variant} | ${r.count} |`);
  });
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const { includeAll, outPath } = parseArgs(process.argv);
  const outFile = outPath || path.join(__dirname, "../question_stats_by_variant_report.md");

  await connectDB();

  const pipeline = [];
  if (!includeAll) pipeline.push({ $match: { isActive: true } });
  pipeline.push(
    {
      $group: {
        _id: { subject: "$subject", variant: "$variant" },
        count: { $sum: 1 },
      },
    },
    { $sort: { "_id.subject": 1, "_id.variant": 1 } }
  );

  const rows = await Question.aggregate(pipeline);
  const total = rows.reduce((sum, r) => sum + (Number(r.count) || 0), 0);

  const md = buildMarkdown(rows, total, includeAll);
  fs.writeFileSync(outFile, md + "\n", "utf8");

  console.log(`[report] OK: ${outFile}`);
  rows.forEach((r) => console.log(`[report] ${r._id.subject} v${r._id.variant}: ${r.count}`));
  console.log(`[report] total: ${total}`);
}

main()
  .catch((err) => {
    console.error("[report] Помилка:", err.message || err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDB();
  });
