/**
 * Safe merge sync: Mongo ← JSON для subject=english (лише UI/formatting поля).
 *
 * Заборонено: повний overwrite, затирати непорожній Mongo порожнім з JSON,
 * змінювати correctAnswer, questionNumber, variant, subject, type, id.
 *
 * Режими:
 *   node scripts/applyEnglishUiSync.js --dry-run
 *   node scripts/applyEnglishUiSync.js --apply [--backup-dir <dir>]
 *
 * Перед --apply: зберігається JSON-backup усіх english-документів з Mongo.
 */

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const Question = require("../models/Question");

const URI = process.env.MONGODB_URI;

/** Поля, які можуть оновлюватися (UI / відображення). */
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
    file: path.join(__dirname, "../data/question_bank/english.json"),
    defaultVariant: 1,
  },
  {
    file: path.join(__dirname, "../data/question_bank_variant2/english_variant_2.json"),
    defaultVariant: 2,
  },
];

function parseArgs() {
  const argv = process.argv.slice(2);
  const out = { dryRun: false, apply: false, backupDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") out.dryRun = true;
    if (argv[i] === "--apply") out.apply = true;
    if (argv[i] === "--backup-dir" && argv[i + 1]) {
      out.backupDir = argv[i + 1];
      i++;
    }
  }
  if (!out.dryRun && !out.apply) {
    out.dryRun = true;
  }
  if (out.dryRun && out.apply) {
    console.error("Вкажіть лише один з режимів: --dry-run або --apply");
    process.exit(1);
  }
  return out;
}

function normEmpty(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === "string" && v.trim() === "") return null;
  if (Array.isArray(v) && v.length === 0) return null;
  return v;
}

function isEmptyForMerge(v) {
  return normEmpty(v) === null;
}

/** Для questionStemUseHtml: false / undefined / null — один «вимкнено». */
function normalizeStemUseHtml(v) {
  if (v === undefined || v === null || v === false) return null;
  return v === true ? true : null;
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
  return arr.map(pickOptionForUi);
}

/** choices (Mixed): об'єкти з key/text нормалізуємо як options; інше лишаємо як є. */
function normalizeChoicesForUi(arr) {
  if (!Array.isArray(arr)) return null;
  return arr.map((c) => {
    if (c && typeof c === "object" && c.key != null) return pickOptionForUi(c);
    return c;
  });
}

function extractUiField(doc, key) {
  if (!doc) return undefined;
  if (key === "options") return normalizeOptionsForUi(doc.options);
  if (key === "items") return normalizeOptionsForUi(doc.items);
  if (key === "leftItems" || key === "rightItems") {
    return normalizeLeftRightItems(doc[key]);
  }
  if (key === "images" && Array.isArray(doc.images)) return [...doc.images];
  if (key === "choices") {
    if (doc.choices == null) return undefined;
    return normalizeChoicesForUi(doc.choices);
  }
  return doc[key];
}

function valuesEqualForField(fieldKey, mongoVal, jsonVal) {
  if (fieldKey === "questionStemUseHtml") {
    return normalizeStemUseHtml(mongoVal) === normalizeStemUseHtml(jsonVal);
  }
  const a = normEmpty(mongoVal);
  const b = normEmpty(jsonVal);
  if (a === null && b === null) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

function loadJsonBank() {
  const all = [];
  for (const src of JSON_SOURCES) {
    const raw = JSON.parse(fs.readFileSync(src.file, "utf8"));
    if (!Array.isArray(raw)) continue;
    for (const q of raw) {
      if (!q || q.subject !== "english") continue;
      const v =
        q.variant === 1 || q.variant === 2 ? q.variant : src.defaultVariant;
      all.push({ ...q, _variant: v, _sourceFile: path.basename(src.file) });
    }
  }
  return all;
}

/** Значення для $set — як у JSON (клон масивів/об'єктів). */
function rawValueForSet(fieldKey, jq) {
  const v = jq[fieldKey];
  if (v === undefined) return undefined;
  if (Array.isArray(v)) return JSON.parse(JSON.stringify(v));
  if (v !== null && typeof v === "object") return JSON.parse(JSON.stringify(v));
  return v;
}

function classifyFieldMerge(fieldKey, mongoVal, jsonVal, jq) {
  const mEmpty = isEmptyForMerge(mongoVal);
  const jEmpty = isEmptyForMerge(jsonVal);

  if (fieldKey === "questionStemUseHtml") {
    if (valuesEqualForField(fieldKey, mongoVal, jsonVal)) {
      return { kind: "SKIP_SAME" };
    }
    if (!mEmpty && jEmpty) {
      return { kind: "SKIP_KEEP_MONGO" };
    }
    if (mEmpty && !jEmpty) {
      return { kind: "FILL", value: rawValueForSet(fieldKey, jq) };
    }
    if (!mEmpty && !jEmpty) {
      if (normalizeStemUseHtml(mongoVal) === normalizeStemUseHtml(jsonVal)) {
        return { kind: "SKIP_SAME" };
      }
      return {
        kind: "CONFLICT",
        mongo: mongoVal,
        json: jsonVal,
      };
    }
    return { kind: "SKIP_SAME" };
  }

  if (valuesEqualForField(fieldKey, mongoVal, jsonVal)) {
    return { kind: "SKIP_SAME" };
  }

  if (!mEmpty && jEmpty) {
    return { kind: "SKIP_KEEP_MONGO" };
  }

  if (mEmpty && !jEmpty) {
    return { kind: "FILL", value: rawValueForSet(fieldKey, jq) };
  }

  return {
    kind: "CONFLICT",
    mongo: mongoVal,
    json: jsonVal,
  };
}

function buildUpdateObject(perField) {
  const $set = {};
  for (const [field, rec] of Object.entries(perField)) {
    if (rec.kind === "FILL") {
      $set[field] = rec.value;
    }
  }
  return $set;
}

async function writeBackup(mongoDocs, backupDir) {
  const dir = backupDir || path.join(__dirname, "../backups");
  fs.mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `english-mongo-backup-${ts}.json`);
  const payload = {
    createdAt: new Date().toISOString(),
    uri: URI,
    filter: { subject: "english" },
    count: mongoDocs.length,
    documents: mongoDocs,
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf8");
  return file;
}

async function main() {
  const args = parseArgs();
  await mongoose.connect(URI);

  const mongoDocs = await Question.find({ subject: "english" }).lean().exec();
  const byKey = new Map();
  for (const d of mongoDocs) {
    const vid = d.variant === 2 ? 2 : 1;
    byKey.set(`${d.id}::v${vid}`, d);
  }

  const jsonQuestions = loadJsonBank();

  const report = {
    APPLY_CANDIDATE: [],
    CONFLICT: [],
    SKIPPED: { same: 0, keepMongo: 0 },
    jsonRowsWithoutMongo: [],
    blockedDocs: [],
    applyPatches: [],
  };

  for (const jq of jsonQuestions) {
    const vid = jq._variant;
    const key = `${jq.id}::v${vid}`;
    const mongo = byKey.get(key);
    if (!mongo) {
      report.jsonRowsWithoutMongo.push({
        id: jq.id,
        variant: vid,
        questionNumber: jq.questionNumber,
        file: jq._sourceFile,
      });
      continue;
    }

    const perField = {};
    let hasFill = false;
    let hasConflict = false;

    for (const fieldKey of UI_FIELD_KEYS) {
      const mongoVal = extractUiField(mongo, fieldKey);
      const jsonVal = extractUiField(jq, fieldKey);
      const decision = classifyFieldMerge(fieldKey, mongoVal, jsonVal, jq);

      if (decision.kind === "SKIP_SAME") {
        report.SKIPPED.same++;
        continue;
      }
      if (decision.kind === "SKIP_KEEP_MONGO") {
        report.SKIPPED.keepMongo++;
        continue;
      }
      if (decision.kind === "FILL") {
        perField[fieldKey] = decision;
        hasFill = true;
        continue;
      }
      if (decision.kind === "CONFLICT") {
        hasConflict = true;
        report.CONFLICT.push({
          id: jq.id,
          variant: vid,
          questionNumber: jq.questionNumber,
          field: fieldKey,
          mongo: decision.mongo,
          json: decision.json,
        });
      }
    }

    if (hasFill && !hasConflict) {
      const $set = buildUpdateObject(perField);
      if (Object.keys($set).length > 0) {
        report.APPLY_CANDIDATE.push({
          id: jq.id,
          variant: vid,
          questionNumber: jq.questionNumber,
          $set,
        });
        report.applyPatches.push({ filter: { id: jq.id, variant: vid }, $set });
      }
    } else if (hasFill && hasConflict) {
      report.blockedDocs.push({
        id: jq.id,
        variant: vid,
        questionNumber: jq.questionNumber,
        reason: "Є і FILL, і CONFLICT у цьому документі — apply не виконується до вирішення конфліктів",
      });
    }
  }

  console.log("=== ENGLISH UI — SAFE MERGE SYNC ===\n");
  console.log(`Mode: ${args.apply ? "APPLY (will run after backup)" : "DRY-RUN"}`);
  console.log(`Mongo URI: ${URI}`);
  console.log(`English docs in Mongo: ${mongoDocs.length}`);
  console.log(`JSON entries: ${jsonQuestions.length}\n`);

  console.log("--- SKIPPED (field-level) ---");
  console.log(`  SKIP_SAME: ${report.SKIPPED.same}`);
  console.log(`  SKIP_KEEP_MONGO (у JSON порожньо / відсутнє — залишаємо Mongo): ${report.SKIPPED.keepMongo}\n`);

  console.log("--- JSON rows без відповідного документа в Mongo (за id + variant) ---\n");
  if (report.jsonRowsWithoutMongo.length === 0) {
    console.log("  (немає)\n");
  } else {
    console.log(`  count: ${report.jsonRowsWithoutMongo.length}`);
    for (const row of report.jsonRowsWithoutMongo) {
      console.log(`  [v${row.variant}] #${row.questionNumber}  ${row.id}  (${row.file})`);
    }
    console.log("");
  }

  if (report.blockedDocs.length > 0) {
    console.log("--- BLOCKED (FILL + CONFLICT в одному документі; apply не застосовується) ---\n");
    for (const b of report.blockedDocs) {
      console.log(`  [v${b.variant}] #${b.questionNumber}  ${b.id}`);
    }
    console.log("");
  }

  console.log("--- APPLY_CANDIDATE (safe FILL only, no conflicts in doc) ---\n");
  if (report.APPLY_CANDIDATE.length === 0) {
    console.log("  (none)\n");
  } else {
    for (const row of report.APPLY_CANDIDATE) {
      console.log(`  [v${row.variant}] #${row.questionNumber}  ${row.id}`);
      console.log(`    $set: ${JSON.stringify(row.$set, null, 2).split("\n").join("\n      ")}`);
    }
    console.log("");
  }

  console.log("--- CONFLICT (both sides non-empty, different — NOT auto-applied) ---\n");
  if (report.CONFLICT.length === 0) {
    console.log("  (none)\n");
  } else {
    for (const c of report.CONFLICT) {
      console.log(`  [v${c.variant}] #${c.questionNumber}  ${c.id}  · ${c.field}`);
      console.log(`    Mongo: ${JSON.stringify(c.mongo)}`);
      console.log(`    JSON:  ${JSON.stringify(c.json)}`);
    }
    console.log("");
  }

  console.log("=== SUMMARY ===");
  console.log(`  Documents with safe FILL only: ${report.APPLY_CANDIDATE.length}`);
  console.log(`  CONFLICT field rows: ${report.CONFLICT.length}`);

  if (args.apply) {
    const backupPath = await writeBackup(mongoDocs, args.backupDir);
    console.log(`\n[backup] written: ${backupPath}`);

    let updated = 0;
    for (const patch of report.applyPatches) {
      if (patch.blocked || !patch.$set) continue;
      const res = await Question.updateOne(patch.filter, { $set: patch.$set }).exec();
      if (res.modifiedCount || res.matchedCount) updated++;
    }
    console.log(`[apply] updateOne calls completed. Matched/updated batches: ${report.APPLY_CANDIDATE.length}`);
  } else {
    console.log("\n[apply] not run (--dry-run). Підтвердіть --apply після перегляду CONFLICT.");
    console.log(
      "\nBackup strategy: при --apply автоматично пишеться JSON у nmt-backend/backups/english-mongo-backup-<timestamp>.json"
    );
    console.log("  Або: --backup-dir /шлях/до/папки");
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
