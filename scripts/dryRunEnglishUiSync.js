/**
 * Dry-run: порівняння UI/formatting полів english між JSON (джерело правди для sync)
 * та MongoDB. Нічого не записує.
 *
 * Запуск:
 *   cd nmt-backend && node scripts/dryRunEnglishUiSync.js
 *
 * Змінні середовища:
 *   MONGODB_URI (за замовчуванням mongodb://127.0.0.1:27017/nmt_platform)
 */

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const Question = require("../models/Question");

const URI = process.env.MONGODB_URI;

/** Поля, які планується синхронізувати Mongo ← JSON (тільки відображення). */
const UI_FIELD_KEYS = [
  "questionText",
  "htmlText",
  "instructionHtml",
  "questionTextAfterImage",
  "questionStemUseHtml",
  "imagePath",
  "images",
  "matchLayout",
  "textBody",
  "choices",
  "taskGroup",
  "groupKey",
  "task",
  "inputStyle",
  "choicePresentation",
  "questionRange",
  "options",
  "leftItems",
  "rightItems",
  "items",
];

const JSON_SOURCES = [
  {
    variant: 1,
    file: path.join(__dirname, "../data/question_bank/english.json"),
    defaultVariant: 1,
  },
  {
    variant: 2,
    file: path.join(__dirname, "../data/question_bank_variant2/english_variant_2.json"),
    defaultVariant: 2,
  },
];

function normEmpty(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === "string" && v.trim() === "") return null;
  if (Array.isArray(v) && v.length === 0) return null;
  return v;
}

function pickOptionForUi(o) {
  if (!o || typeof o !== "object") return o;
  return {
    key: o.key != null ? String(o.key) : "",
    text: o.text != null ? String(o.text) : "",
    image: normEmpty(o.image),
    html: normEmpty(o.html),
  };
}

function normalizeOptionsForUi(arr) {
  if (!Array.isArray(arr)) return null;
  return arr.map(pickOptionForUi);
}

function normalizeLeftRightItems(arr) {
  if (!Array.isArray(arr)) return null;
  return arr.map((o) => {
    if (!o || typeof o !== "object") return o;
    return {
      key: o.key != null ? String(o.key) : "",
      text: o.text != null ? String(o.text) : "",
      image: normEmpty(o.image),
      html: normEmpty(o.html),
    };
  });
}

function extractUiSnapshot(doc) {
  if (!doc || typeof doc !== "object") return {};
  const out = {};
  for (const key of UI_FIELD_KEYS) {
    let v = doc[key];
    if (key === "options" || key === "leftItems" || key === "rightItems" || key === "items") {
      v =
        key === "options"
          ? normalizeOptionsForUi(doc.options)
          : key === "items"
            ? normalizeOptionsForUi(doc.items)
            : normalizeLeftRightItems(doc[key]);
      out[key] = v;
      continue;
    }
    if (key === "images" && Array.isArray(doc.images)) {
      out[key] = [...doc.images];
      continue;
    }
    if (key === "choices") {
      out[key] = doc.choices != null ? doc.choices : null;
      continue;
    }
    out[key] = doc[key] !== undefined ? doc[key] : undefined;
  }
  return out;
}

function stableStringify(obj) {
  return JSON.stringify(obj, Object.keys(obj || {}).sort());
}

function valuesEqual(a, b) {
  return stableStringify(a) === stableStringify(b);
}

function loadJsonBank() {
  const all = [];
  for (const src of JSON_SOURCES) {
    const raw = JSON.parse(fs.readFileSync(src.file, "utf8"));
    if (!Array.isArray(raw)) continue;
    for (const q of raw) {
      if (!q || q.subject !== "english") continue;
      const v =
        q.variant === 1 || q.variant === 2
          ? q.variant
          : src.defaultVariant;
      all.push({ ...q, _variant: v, _sourceFile: path.basename(src.file) });
    }
  }
  return all;
}

async function main() {
  await mongoose.connect(URI);
  const mongoDocs = await Question.find({ subject: "english" }).lean().exec();
  const byKey = new Map();
  for (const d of mongoDocs) {
    const vid = d.variant === 2 ? 2 : 1;
    byKey.set(`${d.id}::v${vid}`, d);
  }

  const jsonQuestions = loadJsonBank();
  const report = {
    uri: URI,
    dryRun: true,
    mongoEnglishCount: mongoDocs.length,
    jsonEnglishCount: jsonQuestions.length,
    byVariant: { 1: [], 2: [] },
    missingInMongo: [],
    extraInMongoNotInJson: [],
  };

  const jsonIdVariant = new Set();
  for (const jq of jsonQuestions) {
    jsonIdVariant.add(`${jq.id}::v${jq._variant}`);
  }

  for (const m of mongoDocs) {
    const vid = m.variant === 2 ? 2 : 1;
    const k = `${m.id}::v${vid}`;
    if (!jsonIdVariant.has(k)) {
      report.extraInMongoNotInJson.push({
        id: m.id,
        variant: vid,
        questionNumber: m.questionNumber,
      });
    }
  }

  for (const jq of jsonQuestions) {
    const vid = jq._variant;
    const key = `${jq.id}::v${vid}`;
    const mongo = byKey.get(key);

    const jsonSnap = extractUiSnapshot(jq);
    const mongoSnap = mongo ? extractUiSnapshot(mongo) : null;

    const diffs = [];
    if (!mongo) {
      report.missingInMongo.push({
        id: jq.id,
        variant: vid,
        questionNumber: jq.questionNumber,
        sourceFile: jq._sourceFile,
      });
      report.byVariant[vid].push({
        id: jq.id,
        questionNumber: jq.questionNumber,
        status: "MISSING_IN_MONGO",
        diffs: [],
      });
      continue;
    }

    for (const field of UI_FIELD_KEYS) {
      const jVal = jsonSnap[field];
      const mVal = mongoSnap[field];
      const jN = normEmpty(jVal);
      const mN = normEmpty(mVal);
      if (valuesEqual(jN, mN)) continue;
      const jsonEmpty = jN === null || jN === undefined;
      const mongoHas = mN !== null && mN !== undefined;
      let kind = "UPDATE_CANDIDATE";
      if (mongoHas && jsonEmpty) {
        kind = "LOSS_RISK_IF_OVERWRITE";
      } else if (!mongoHas && !jsonEmpty) {
        kind = "FILL_FROM_JSON";
      }
      diffs.push({
        field,
        kind,
        mongo: mVal === undefined ? null : mVal,
        json: jVal === undefined ? null : jVal,
      });
    }

    if (diffs.length > 0) {
      report.byVariant[vid].push({
        id: jq.id,
        questionNumber: jq.questionNumber,
        status: "NEEDS_SYNC",
        diffs,
      });
    } else {
      report.byVariant[vid].push({
        id: jq.id,
        questionNumber: jq.questionNumber,
        status: "OK",
        diffs: [],
      });
    }
  }

  await mongoose.disconnect();

  const needsSyncV1 = report.byVariant[1].filter((x) => x.status === "NEEDS_SYNC");
  const needsSyncV2 = report.byVariant[2].filter((x) => x.status === "NEEDS_SYNC");

  console.log("=== ENGLISH UI SYNC — DRY-RUN (no writes) ===\n");
  console.log(`Mongo URI: ${report.uri}`);
  console.log(`Mongo english documents: ${report.mongoEnglishCount}`);
  console.log(`JSON english entries: ${report.jsonEnglishCount}`);
  console.log(`Missing in Mongo (in JSON, not in DB): ${report.missingInMongo.length}`);
  console.log(`In Mongo but not in JSON banks: ${report.extraInMongoNotInJson.length}\n`);

  for (const v of [1, 2]) {
    const rows = report.byVariant[v];
    const need = rows.filter((r) => r.status === "NEEDS_SYNC");
    const ok = rows.filter((r) => r.status === "OK");
    const miss = rows.filter((r) => r.status === "MISSING_IN_MONGO");
    console.log(`--- Variant ${v} ---`);
    console.log(`  OK: ${ok.length} | NEEDS_SYNC: ${need.length} | MISSING_IN_MONGO: ${miss.length}\n`);

    for (const row of need) {
      console.log(`  [v${v}] #${row.questionNumber}  id=${row.id}`);
      for (const d of row.diffs) {
        console.log(`    · ${d.field}  [${d.kind}]`);
        console.log(`      old (Mongo): ${JSON.stringify(d.mongo)}`);
        console.log(`      new (JSON):  ${JSON.stringify(d.json)}`);
      }
      console.log("");
    }
  }

  if (report.missingInMongo.length) {
    console.log("--- Missing in Mongo (from JSON) ---\n");
    for (const m of report.missingInMongo) {
      console.log(
        `  v${m.variant} #${m.questionNumber} ${m.id} (${m.sourceFile})`
      );
    }
    console.log("");
  }

  if (report.extraInMongoNotInJson.length) {
    console.log("--- In Mongo but not in JSON bank files ---\n");
    for (const e of report.extraInMongoNotInJson) {
      console.log(`  v${e.variant} #${e.questionNumber} ${e.id}`);
    }
    console.log("");
  }

  console.log("=== SUMMARY ===");
  console.log(
    `Variant 1: ${needsSyncV1.length} question(s) need UI field sync`
  );
  console.log(
    `Variant 2: ${needsSyncV2.length} question(s) need UI field sync`
  );
  console.log("\nNext step: review diffs above, then run apply script (when added) with --apply.");
  console.log("This script never writes to Mongo.\n");

  return report;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
