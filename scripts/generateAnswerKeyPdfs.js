/**
 * Генерує PDF з правильними відповідями з банку питань (усі предмети, крім англійської).
 * Вихід: docs/answer_keys_pdf/<предмет>/kluch.pdf
 *
 * Запуск з каталогу nmt-backend: node scripts/generateAnswerKeyPdfs.js
 */

const fs = require("fs");
const path = require("path");

const pdfMake = require("pdfmake");
const vfsFonts = require("pdfmake/build/vfs_fonts");
const virtualfs = require("pdfmake/js/virtual-fs").default;

const BANK_DIR = path.join(__dirname, "../data/question_bank");
const OUT_ROOT = path.join(__dirname, "../docs/answer_keys_pdf");

const SUBJECTS = [
  { file: "ukr_language.json", slug: "ukr_language", title: "Українська мова" },
  { file: "math.json", slug: "math", title: "Математика" },
  { file: "history.json", slug: "history", title: "Історія України" },
  { file: "ukr_literature.json", slug: "ukr_literature", title: "Українська література" },
  { file: "chemistry.json", slug: "chemistry", title: "Хімія" },
  { file: "physics.json", slug: "physics", title: "Фізика" },
];

function loadBank(fileName) {
  const p = path.join(BANK_DIR, fileName);
  const raw = fs.readFileSync(p, "utf8");
  return JSON.parse(raw);
}

function sortNumKeys(obj) {
  return Object.keys(obj).sort((a, b) => Number(a) - Number(b));
}

function optionTextByKey(q, key) {
  const k = String(key ?? "").trim();
  if (!k || !Array.isArray(q.options)) return "";
  const o = q.options.find((x) => String(x.key).trim() === k);
  return o && o.text != null ? String(o.text).replace(/\s+/g, " ").trim() : "";
}

function formatCorrectAnswer(q) {
  const t = q.type;
  const ca = q.correctAnswer;

  if (t === "matching" && ca && typeof ca === "object" && !Array.isArray(ca)) {
    const lines = sortNumKeys(ca).map((row) => `${row} → ${ca[row]}`);
    return lines.join("; ");
  }

  if (t === "multi_select" && Array.isArray(ca)) {
    return [...ca].map(String).sort().join(", ");
  }

  if (t === "structured_open") {
    const subs = Array.isArray(q.subQuestions) ? q.subQuestions : [];
    if (subs.length) {
      return subs
        .map((s) => {
          const key = s.key != null ? String(s.key) : "";
          const ans =
            s.correctAnswer != null
              ? String(s.correctAnswer)
              : ca && typeof ca === "object" && ca[key] != null
                ? String(ca[key])
                : "";
          return key ? `${key}: ${ans}` : ans;
        })
        .join("; ");
    }
    if (ca && typeof ca === "object" && !Array.isArray(ca)) {
      return sortNumKeys(ca)
        .map((k) => `${k}: ${ca[k]}`)
        .join("; ");
    }
  }

  if (t === "single_choice" || t === "single") {
    const letter = ca != null ? String(ca).trim() : "";
    const opt = optionTextByKey(q, letter);
    if (letter && opt) return `${letter} (${opt})`;
    return letter || "—";
  }

  if (ca === undefined || ca === null) return "—";
  if (typeof ca === "object" && !Array.isArray(ca)) {
    return sortNumKeys(ca)
      .map((k) => `${k}: ${ca[k]}`)
      .join("; ");
  }
  return String(ca);
}

function ensureVfsFonts() {
  for (const k of Object.keys(vfsFonts)) {
    virtualfs.writeFileSync(k, Buffer.from(vfsFonts[k], "base64"));
  }
  pdfMake.setFonts({
    Roboto: {
      normal: "Roboto-Regular.ttf",
      bold: "Roboto-Medium.ttf",
      italics: "Roboto-Italic.ttf",
      bolditalics: "Roboto-MediumItalic.ttf",
    },
  });
}

function buildDocDefinition(subjectTitle, rows) {
  const header = {
    text: subjectTitle,
    font: "Roboto",
    fontSize: 16,
    bold: true,
    margin: [0, 0, 0, 6],
  };
  const sub = {
    text: "Правильні відповіді (банк питань, без англійської мови)",
    font: "Roboto",
    fontSize: 10,
    color: "#444444",
    margin: [0, 0, 0, 16],
  };
  const body = rows.map((r) => ({
    text: [{ text: `${r.num}. `, bold: true }, { text: r.answer, font: "Roboto" }],
    font: "Roboto",
    fontSize: 11,
    margin: [0, 0, 0, 6],
  }));
  return {
    info: {
      title: `Ключ — ${subjectTitle}`,
      author: "nmt-app",
    },
    pageMargins: [48, 48, 48, 48],
    content: [header, sub, ...body],
    defaultStyle: {
      font: "Roboto",
      fontSize: 11,
    },
  };
}

async function writeSubjectPdf(subjectTitle, rows, outPath) {
  const doc = pdfMake.createPdf(buildDocDefinition(subjectTitle, rows));
  await doc.write(outPath);
}

async function main() {
  pdfMake.setUrlAccessPolicy(() => false);
  ensureVfsFonts();

  for (const sub of SUBJECTS) {
    const list = loadBank(sub.file).filter((q) => q.isActive !== false);
    list.sort((a, b) => Number(a.questionNumber) - Number(b.questionNumber));
    const rows = list.map((q) => ({
      num: q.questionNumber,
      answer: formatCorrectAnswer(q),
    }));

    const dir = path.join(OUT_ROOT, sub.slug);
    fs.mkdirSync(dir, { recursive: true });
    const outFile = path.join(dir, "kluch.pdf");
    await writeSubjectPdf(sub.title, rows, outFile);
    console.log("OK", outFile, `(${rows.length} питань)`);
  }

  console.log("\nГотово:", OUT_ROOT);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
