/**
 * Діагностика полів correctAnswer у JSON-банках (без змін у файлах і БД).
 *
 *   node scripts/auditCorrectAnswerKeys.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

const BANKS = [
  { label: "geography variant 1", file: "data/question_bank/geography.json" },
  { label: "geography variant 2", file: "data/question_bank_variant2/geography_variant_2.json" },
  { label: "biology variant 1", file: "data/question_bank/biology.json" },
  { label: "biology variant 2", file: "data/question_bank_variant2/biology_variant_2.json" },
];

function isEmpty(ca) {
  if (ca === undefined || ca === null) return true;
  if (typeof ca === "string" && ca.trim() === "") return true;
  if (Array.isArray(ca) && ca.length === 0) return true;
  if (typeof ca === "object" && !Array.isArray(ca) && Object.keys(ca).length === 0) return true;
  return false;
}

function validateByType(q, ca) {
  const t = q.type;
  const id = q.id || "?";
  const n = q.questionNumber;

  if (t === "single_choice") {
    if (typeof ca !== "string") return `очікувався рядок (A–E), отримано ${typeof ca}`;
    const s = ca.trim();
    if (!s) return "порожній рядок";
    if (!/^[A-Ea-e]$/.test(s)) return `підозрілий формат single: "${ca}" (очікується одна латинська літера A–E)`;
    return null;
  }

  if (t === "open_numeric") {
    if (typeof ca !== "string" && typeof ca !== "number")
      return `очікувався рядок або число, отримано ${typeof ca}`;
    const s = String(ca).trim();
    if (!s) return "порожнє значення";
    return null;
  }

  if (t === "multi_select") {
    if (!Array.isArray(ca)) return `очікувався масив ключів, отримано ${typeof ca}`;
    if (ca.length !== 3) return `очікувалось 3 правильні варіанти, отримано ${ca.length} елементів`;
    for (let i = 0; i < ca.length; i += 1) {
      const x = ca[i];
      if (typeof x !== "string" || x.trim() === "") return `елемент [${i}] порожній або не рядок`;
    }
    return null;
  }

  if (t === "matching") {
    if (ca === null || typeof ca !== "object" || Array.isArray(ca))
      return `очікувався об'єкт { "1": "A", ... }, отримано ${Array.isArray(ca) ? "масив" : typeof ca}`;
    const keys = Object.keys(ca).sort((a, b) => Number(a) - Number(b));
    if (keys.length !== 4) return `очікувалось 4 пари left→right, ключів: ${keys.length}`;
    const want = ["1", "2", "3", "4"];
    for (const k of want) {
      if (!(k in ca)) return `немає ключа "${k}" у correctAnswer`;
      const v = ca[k];
      if (typeof v !== "string" || !/^[A-E]$/.test(v))
        return `значення для "${k}" має бути латинською A–E, отримано: ${JSON.stringify(v)}`;
    }
    return null;
  }

  if (t === "sequence") {
    if (!Array.isArray(ca)) return `очікувався масив з 3 елементів, отримано ${typeof ca}`;
    if (ca.length !== 3) return `очікувалось 3 позиції, отримано ${ca.length}`;
    for (let i = 0; i < 3; i += 1) {
      const x = ca[i];
      if (typeof x !== "string" || !/^[123]$/.test(x.trim()))
        return `позиція [${i}] має бути "1", "2" або "3", отримано ${JSON.stringify(x)}`;
    }
    return null;
  }

  return `невідомий тип питання: ${t} (${id} №${n})`;
}

function auditBank(absPath, label) {
  if (!fs.existsSync(absPath)) {
    return {
      label,
      file: absPath,
      missingFile: true,
      total: 0,
      valid: 0,
      problems: [],
    };
  }
  const list = JSON.parse(fs.readFileSync(absPath, "utf8"));
  if (!Array.isArray(list)) {
    return { label, file: absPath, parseError: true, total: 0, valid: 0, problems: ["Файл не є масивом"] };
  }

  const problems = [];
  let valid = 0;

  list.forEach((q, idx) => {
    const id = q && q.id != null ? String(q.id) : `(index ${idx})`;
    const num = q && q.questionNumber != null ? q.questionNumber : "?";
    const prefix = `${id} №${num}`;

    if (!("correctAnswer" in q)) {
      problems.push({ level: "missing", ref: prefix, detail: "поля correctAnswer немає" });
      return;
    }
    const ca = q.correctAnswer;
    if (ca === undefined) {
      problems.push({ level: "missing", ref: prefix, detail: "correctAnswer === undefined" });
      return;
    }
    if (isEmpty(ca)) {
      problems.push({
        level: "empty",
        ref: prefix,
        detail: `порожнє значення (${JSON.stringify(ca)})`,
      });
      return;
    }

    const err = validateByType(q, ca);
    if (err) {
      problems.push({
        level: "format",
        ref: prefix,
        type: q.type,
        detail: err,
      });
      return;
    }
    valid += 1;
  });

  return {
    label,
    file: absPath,
    total: list.length,
    valid,
    problems,
  };
}

function main() {
  console.log("=== auditCorrectAnswerKeys — geography & biology ===\n");

  const summary = [];

  for (const b of BANKS) {
    const abs = path.join(ROOT, b.file);
    const r = auditBank(abs, b.label);

    const ok = !r.missingFile && !r.parseError && r.problems.length === 0 && r.total > 0 && r.valid === r.total;
    summary.push({ label: b.label, ok, r });

    console.log(`— ${b.label}`);
    if (r.missingFile) {
      console.log(`  Файл не знайдено: ${abs}`);
      console.log(`  Статус: є проблеми (немає файлу)\n`);
      continue;
    }
    if (r.parseError) {
      console.log(`  Статус: є проблеми\n`);
      continue;
    }
    console.log(`  Файл: ${b.file}`);
    console.log(`  Усього питань: ${r.total}`);
    console.log(`  Валідний correctAnswer: ${r.valid}`);
    console.log(`  Проблемних: ${r.problems.length}`);

    if (r.problems.length) {
      const by = { missing: [], empty: [], format: [] };
      r.problems.forEach((p) => {
        if (by[p.level]) by[p.level].push(p);
        else by.format.push(p);
      });
      if (by.missing.length) {
        console.log(`  Без поля / undefined:`);
        by.missing.forEach((p) => console.log(`    • ${p.ref}: ${p.detail}`));
      }
      if (by.empty.length) {
        console.log(`  Порожні:`);
        by.empty.forEach((p) => console.log(`    • ${p.ref}: ${p.detail}`));
      }
      if (by.format.length) {
        console.log(`  Формат / тип:`);
        by.format.forEach((p) =>
          console.log(`    • ${p.ref} [${p.type || "?"}]: ${p.detail}`)
        );
      }
    }
    console.log(`  Підсумок: ${ok ? "OK" : "є проблеми"}\n`);
  }

  console.log("— Короткий звіт —");
  summary.forEach(({ label, ok, r }) => {
    if (r.missingFile) {
      console.log(`  ${label}: є проблеми (файл відсутній)`);
    } else if (r.parseError) {
      console.log(`  ${label}: є проблеми (помилка JSON)`);
    } else {
      console.log(`  ${label}: ${ok ? "OK" : "є проблеми"}`);
    }
  });
}

main();
