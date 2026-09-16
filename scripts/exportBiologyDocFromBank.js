/**
 * Відновлює doc/biology_variant_1.json з data/question_bank/biology.json
 * (зворотна операція до compileBiologyBank.js), щоб doc не розходився з банком після помилкового fill з _bio_tasks_raw.
 */
const fs = require("fs");
const path = require("path");

const BANK = path.join(__dirname, "../data/question_bank/biology.json");
const DOC = path.join(__dirname, "../../doc/biology_variant_1.json");

function latinToUaLetter(ch) {
  const c = String(ch || "").toUpperCase();
  const map = { A: "A", B: "Б", C: "В", D: "Г", E: "Д" };
  return map[c] || c;
}

function matchingDocStringFromCorrect(caObj) {
  if (!caObj || typeof caObj !== "object") return "";
  const order = ["1", "2", "3", "4"];
  return order.map((k) => latinToUaLetter(caObj[k])).join("");
}

function main() {
  const bank = JSON.parse(fs.readFileSync(BANK, "utf8"));
  const out = [];

  for (const q of bank) {
    if (q.variant !== 1 || q.subject !== "biology") continue;

    const base = {
      id: q.id,
      questionNumber: q.questionNumber,
      subject: "biology",
      variant: 1,
    };

    if (q.type === "single_choice") {
      const opts = q.options || [];
      const docOpts = {
        A: opts[0]?.text ?? "",
        Б: opts[1]?.text ?? "",
        В: opts[2]?.text ?? "",
        Г: opts[3]?.text ?? "",
      };
      const ca = latinToUaLetter(q.correctAnswer);
      const row = {
        ...base,
        type: "single",
        questionText: q.questionText || "",
        options: docOpts,
        correctAnswer: ca,
      };
      if (q.questionStemUseHtml) row.questionStemUseHtml = true;
      if (Array.isArray(q.images) && q.images.length) row.images = q.images;
      if (q.stemImage === null) row.stemImage = null;
      else if (q.stemImage) row.stemImage = q.stemImage;
      out.push(row);
      continue;
    }

    if (q.type === "matching") {
      const left = (q.leftItems || []).map((x) => x.text);
      const right = (q.rightItems || []).map((x) => x.text);
      const optOrder = ["A", "Б", "В", "Г", "Д"];
      const opts = {};
      for (let i = 0; i < Math.min(5, right.length); i += 1) {
        opts[optOrder[i]] = right[i] || "";
      }
      out.push({
        ...base,
        type: "matching",
        questionText: (q.htmlText || q.questionText || "").replace(/\n/g, "\n"),
        matchingLeft: left.length ? left : undefined,
        options: opts,
        correctAnswer: matchingDocStringFromCorrect(q.correctAnswer),
      });
      continue;
    }

    if (q.type === "open_numeric") {
      out.push({
        ...base,
        type: "open_numeric",
        questionText: q.questionText || "",
        correctAnswer: String(q.correctAnswer || "").trim(),
      });
      continue;
    }

    console.warn("Пропуск типу", q.id, q.type);
  }

  out.sort((a, b) => a.questionNumber - b.questionNumber);
  fs.writeFileSync(DOC, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log("[exportBiologyDocFromBank] OK", out.length, "→", DOC);
}

main();
