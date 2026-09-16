/**
 * Заповнює doc/biology_variant_1.json з _bio_tasks_raw.json (завантажити через _parseTasksArray.js).
 */
const fs = require("fs");
const path = require("path");

const TASKS = require("./_bio_tasks_raw.json");
const DOC = path.join(__dirname, "../../doc/biology_variant_1.json");

function stripHtml(html) {
  if (!html || typeof html !== "string") return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Видаляє невидимі символи на кшталт BOM перед літерою варіанту */
function normLetter(s) {
  return String(s || "").replace(/^\uFEFF+/, "").trim();
}

function extractOptionsAbvg(html) {
  const out = { A: "", Б: "", В: "", Г: "" };
  if (!html) return out;
  const re = /<strong[^>]*>\s*([\uFEFF\s]*)([АБВГ])\s*<\/strong>\s*(?:<span[^>]*>)?\s*([^<]*)/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const letter = normLetter(m[2]);
    const text = stripHtml(m[3]);
    if (letter === "А") out.A = text;
    else if (letter === "Б") out.Б = text;
    else if (letter === "В") out.В = text;
    else if (letter === "Г") out.Г = text;
  }
  return out;
}

function extractOptionsAbvgd(html) {
  const out = { A: "", Б: "", В: "", Г: "", Д: "" };
  if (!html) return out;
  const re = /<strong[^>]*>\s*([\uFEFF\s]*)([АБВГД])\s*<\/strong>\s*(?:<span[^>]*>)?\s*([^<]*)/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const letter = normLetter(m[2]);
    const text = stripHtml(m[3]);
    if (letter === "А") out.A = text;
    else if (letter === "Б") out.Б = text;
    else if (letter === "В") out.В = text;
    else if (letter === "Г") out.Г = text;
    else if (letter === "Д") out.Д = text;
  }
  return out;
}

function stemHtmlBeforeOptions(combined) {
  const re = /<p[^>]*>\s*<strong[^>]*>\s*[\uFEFF\s]*А\s*<\/strong>/i;
  let idx = combined.search(re);
  if (idx === -1) {
    idx = combined.search(/<strong[^>]*>\s*[\uFEFF\s]*А\s*<\/strong>/i);
  }
  if (idx === -1) return combined;
  return combined.slice(0, idx);
}

function taskCombinedHtml(task) {
  const items = task.content?.items || [];
  const text = items.filter((x) => x.type === "text").map((x) => x.text).join("");
  const add = items.filter((x) => x.type === "additionalText").map((x) => x.additionalText).join("");
  return text + add;
}

function fillSingleFromTask(task) {
  const combined = taskCombinedHtml(task);
  if (/^\$[0-9]+$/.test((task.content?.items || []).find((x) => x.type === "text")?.text?.trim() || "")) {
    return {
      questionText:
        "Умова та варіанти відповіді в оригіналі подані як зображення; у даних сайту замість тексту — службовий плейсхолдер.",
      options: { A: "", Б: "", В: "", Г: "" },
      _problem: true,
    };
  }
  if (combined.includes("$34") && !extractOptionsAbvg(combined).A) {
    const stemOnly = stripHtml(taskCombinedHtml({ content: { items: task.content.items.filter((x) => x.type === "text") } }));
    return {
      questionText:
        stemOnly ||
        "Умова частково подана вище; варіанти відповіді в оригіналі подані як зображення (плейсхолдер $34).",
      options: { A: "", Б: "", В: "", Г: "" },
      _problem: true,
    };
  }
  const opts = extractOptionsAbvg(combined);
  const stem = stripHtml(stemHtmlBeforeOptions(combined));
  return { questionText: stem, options: opts };
}

function fillMatchingFromTask(task) {
  const combined = taskCombinedHtml(task);
  const items = task.content?.items || [];
  const textItem = items.find((x) => x.type === "text");
  const addItem = items.find((x) => x.type === "additionalText");
  let stem = stripHtml(textItem?.text || "");
  if (task._id === "7208a2a1-08c1-4a5d-b3b3-dd7932461e66") {
    stem =
      "Увідповідніть плід (1–4) із продуктом, який з нього виготовляють (А–Д).\n\n1 — сім’янка\n2 — ягода\n3 — кістянка\n4 — яблуко";
  }
  if (stem === "$35" || stem === "$36") {
    return {
      questionText:
        "Умова в оригіналі не підставлена в HTML (плейсхолдер " + stem + "); див. зображення на сайті.",
      options: { A: "", Б: "", В: "", Г: "", Д: "" },
      _problem: true,
    };
  }
  const opts = extractOptionsAbvgd((addItem && addItem.additionalText) || combined);
  const hasFive = items.filter((x) => x.type === "image" && x.imgUrl).length >= 4;
  if (!opts.A && hasFive) {
    return {
      questionText: stem,
      options: {
        A: "Варіант А (див. зображення праворуч)",
        Б: "Варіант Б (див. зображення праворуч)",
        В: "Варіант В (див. зображення праворуч)",
        Г: "Варіант Г (див. зображення праворуч)",
        Д: "Варіант Д (див. зображення праворуч)",
      },
    };
  }
  return { questionText: stem, options: opts };
}

function fillSequenceFromTask(task) {
  const combined = taskCombinedHtml(task);
  const stem = stripHtml(stemHtmlBeforeOptions(combined)) || stripHtml(combined);
  return { questionText: stem };
}

function main() {
  const doc = JSON.parse(fs.readFileSync(DOC, "utf8"));
  if (doc.length !== 30 || TASKS.length !== 30) {
    console.error("Очікувалось 30 питань у doc та tasks");
    process.exit(1);
  }

  const problems = [];

  for (let i = 0; i < 30; i += 1) {
    const qn = i + 1;
    const row = doc[i];
    const task = TASKS[i];
    if (!task || row.questionNumber !== qn) {
      console.error("Mismatch index", i);
      process.exit(1);
    }

    if (row.type === "single" || row.type === "single_choice") {
      const r = fillSingleFromTask(task);
      row.questionText = r.questionText;
      row.options = r.options;
      if (r._problem) problems.push(qn);
      continue;
    }

    if (row.type === "matching") {
      const r = fillMatchingFromTask(task);
      row.questionText = r.questionText;
      row.options = r.options;
      if (r._problem) problems.push(qn);
      continue;
    }

    if (row.type === "sequence") {
      const r = fillSequenceFromTask(task);
      row.questionText = r.questionText;
      if (r._problem) problems.push(qn);
      continue;
    }
  }

  fs.writeFileSync(DOC, JSON.stringify(doc, null, 2) + "\n", "utf8");
  console.log("OK wrote", DOC);
  if (problems.length) {
    console.log("Проблемні (плейсхолдери / лише зображення):", problems.join(", "));
  }
}

main();
