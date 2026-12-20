#!/usr/bin/env node
/**
 * Порівняння точності розбору питань: ШІ (Groq) проти евристичного парсера на розмічених файлах.
 *
 *   node scripts/benchmark_import_parsers.js --dir <папка> [--subject math] [--no-ai] [--json out.json]
 *
 * У папці для кожного файлу <name>.docx|.pdf|.txt має лежати <name>.expected.json — еталон розмітки:
 *   [{ "type": "single", "options": 4, "correct": "Б" }, { "type": "open", "correct": "12" }, ...]
 * Типи: single, open, matching, multi_select, sequence, cloze_matching, structured_open (синоніми зводяться).
 * Поля options і correct необов'язкові (порівнюються, лише якщо вказані). Порядок = порядок питань у файлі.
 *
 * Метрики (на кожен файл і сумарно): збіг кількості питань; частка питань із правильним типом;
 * частка з правильною кількістю варіантів; частка з правильним ключем; час розбору.
 * Для ШІ потрібен GROQ_API_KEY; кожен виклик надсилає текст файлу стороннім сервісом — використовуйте
 * лише власні або несекретні матеріали.
 */
const fs = require("fs");
const path = require("path");
const { extractTextFromFile } = require("../helpers/documentTextExtractor");
const { parseQuestionsFromText } = require("../helpers/questionImportParser");
const { aiConfig, parseQuestionsWithAi } = require("../helpers/aiQuestionParser");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const DIR = arg("dir", "");
const SUBJECT = arg("subject", "math");
const OUT = arg("json", "");
const NO_AI = process.argv.includes("--no-ai");

if (!DIR || !fs.existsSync(DIR)) {
  console.error("Вкажіть --dir з файлами та *.expected.json");
  process.exit(2);
}

const norm = (v) => String(v ?? "").trim().toLowerCase();
// синоніми типів (як у services/scoringService.js): single_choice = single, match = matching тощо
const TYPE_ALIASES = { single_choice: "single", match: "matching", open_numeric: "open", number: "open", multiple: "multi_select", cloze: "cloze_matching", group: "structured_open" };
const typeOf = (v) => TYPE_ALIASES[norm(v)] || norm(v);
const optCount = (q) => (Array.isArray(q.options) ? q.options.length : Array.isArray(q.optionHtml) ? q.optionHtml.length : 0);
const correctOf = (q) => (q.correct !== undefined ? q.correct : q.correctAnswer);

function score(got, expected) {
  const n = Math.min(got.length, expected.length);
  let type = 0, opts = 0, optsTotal = 0, key = 0, keyTotal = 0;
  for (let i = 0; i < n; i += 1) {
    const g = got[i], e = expected[i];
    if (typeOf(g.type) === typeOf(e.type)) type += 1;
    if (e.options != null) { optsTotal += 1; if (optCount(g) === e.options) opts += 1; }
    if (e.correct != null) { keyTotal += 1; if (norm(JSON.stringify(correctOf(g))) === norm(JSON.stringify(e.correct)) || norm(correctOf(g)) === norm(e.correct)) key += 1; }
  }
  return {
    countOk: got.length === expected.length,
    got: got.length,
    expected: expected.length,
    type, typeTotal: expected.length,
    opts, optsTotal,
    key, keyTotal,
  };
}

(async () => {
  const ai = aiConfig();
  const useAi = ai.available && !NO_AI;
  if (!useAi) console.log(NO_AI ? "ШІ вимкнено (--no-ai)." : "GROQ_API_KEY не задано — вимірюю лише евристику.");

  const files = fs.readdirSync(DIR).filter((f) => /\.(docx|pdf|txt)$/i.test(f) && !/\.expected\.json$/i.test(f));
  const rows = [];
  for (const f of files) {
    const expPath = path.join(DIR, f.replace(/\.[^.]+$/, "") + ".expected.json");
    if (!fs.existsSync(expPath)) { console.warn(`Пропуск ${f}: немає ${path.basename(expPath)}`); continue; }
    const expected = JSON.parse(fs.readFileSync(expPath, "utf8"));
    const extracted = extractTextFromFile(fs.readFileSync(path.join(DIR, f)), f);
    const text = extracted.text || "";
    const context = { singleSubjectMode: false, subject: SUBJECT };

    let t = performance.now();
    const heur = parseQuestionsFromText(text, context).questions;
    const heurMs = Math.round(performance.now() - t);
    const row = { file: f, heuristic: { ...score(heur, expected), ms: heurMs } };

    if (useAi) {
      t = performance.now();
      const r = await parseQuestionsWithAi(text, context);
      row.ai = { ...score(r.questions || [], expected), ms: Math.round(performance.now() - t), error: r.error || "" };
    }
    rows.push(row);
    console.log(`${f}: евристика ${row.heuristic.got}/${expected.length}${row.ai ? `, ШІ ${row.ai.got}/${expected.length}` : ""}`);
  }

  const total = (engine) => {
    const rs = rows.map((r) => r[engine]).filter(Boolean);
    const sum = (k) => rs.reduce((t, r) => t + r[k], 0);
    const ratio = (a, b) => (sum(b) ? Math.round((sum(a) / sum(b)) * 1000) / 10 : null);
    return {
      files: rs.length,
      count_match_files_pct: rs.length ? Math.round((rs.filter((r) => r.countOk).length / rs.length) * 1000) / 10 : null,
      type_pct: ratio("type", "typeTotal"),
      options_pct: ratio("opts", "optsTotal"),
      key_pct: ratio("key", "keyTotal"),
      ms_median: rs.length ? rs.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(rs.length / 2)] : null,
    };
  };
  const summary = { heuristic: total("heuristic"), ...(useAi ? { ai: total("ai") } : {}) };
  console.log("\nПідсумок:");
  console.table(summary);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ model: useAi ? ai.model : null, subject: SUBJECT, rows, summary }, null, 2));
})().catch((e) => { console.error(e); process.exit(2); });
