/**
 * Збірка data/question_bank/geography.json з _geography_chatgpt_source.json
 * node scripts/buildGeographyBankFromChatgpt.js
 */

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../data/question_bank/_geography_chatgpt_source.json");
const OUT = path.join(__dirname, "../data/question_bank/geography.json");

const UK_TO_LAT = { А: "A", Б: "B", В: "C", Г: "D" };

function imagePathFromField(name) {
  const s = String(name || "").trim();
  if (!s) return null;
  const base = s.replace(/^\/?images\/question_bank\//, "").replace(/^\//, "");
  if (!base.endsWith(".png") && !base.endsWith(".jpg")) {
    return `/images/question_bank/${base}`;
  }
  return `/images/question_bank/${base.split("/").pop()}`;
}

function mapCorrectSingle(userAns) {
  const a = String(userAns).trim();
  if (/^[ABCD]$/.test(a)) return a;
  if (UK_TO_LAT[a]) return UK_TO_LAT[a];
  return a;
}

function optionsFromObject(obj) {
  if (!obj || typeof obj !== "object") return [];
  const order = ["A", "Б", "В", "Г"];
  const latin = ["A", "B", "C", "D"];
  return order
    .filter((k) => obj[k] != null)
    .map((k, i) => {
      const val = obj[k];
      if (typeof val === "string" && val.includes(".png")) {
        const fn = val.replace(/^\/?images\/question_bank\//, "");
        return { key: latin[i], text: "", image: imagePathFromField(fn) };
      }
      return { key: latin[i], text: String(val) };
    });
}

function multiOptionsFromObject(obj) {
  const out = [];
  for (let n = 1; n <= 7; n += 1) {
    const k = String(n);
    if (obj[k] != null) {
      out.push({ key: k, text: String(obj[k]) });
    }
  }
  return out;
}

function splitDigits(s) {
  return String(s)
    .trim()
    .split("")
    .filter((c) => /\d/.test(c));
}

function transform() {
  const list = JSON.parse(fs.readFileSync(SRC, "utf8"));
  const out = [];

  for (const q of list) {
    const n = q.questionNumber;
    const src = { file: "гео.pdf", variant: "Географія НМТ, варіант 1" };

    if (q.type === "single") {
      const options = optionsFromObject(q.options);
      out.push({
        id: `geography_${n}`,
        subject: "geography",
        block: 2,
        type: "single_choice",
        questionNumber: n,
        questionText: q.questionText,
        options,
        correctAnswer: mapCorrectSingle(q.correctAnswer),
        imagePath: imagePathFromField(q.image),
        source: src,
        isActive: true,
      });
    } else if (q.type === "open") {
      out.push({
        id: `geography_${n}`,
        subject: "geography",
        block: 2,
        type: "open_numeric",
        questionNumber: n,
        questionText: q.questionText,
        correctAnswer: String(q.correctAnswer).trim(),
        unit: "",
        options: [],
        imagePath: imagePathFromField(q.image),
        source: src,
        isActive: true,
      });
    } else if (q.type === "multiple") {
      out.push({
        id: `geography_${n}`,
        subject: "geography",
        block: 2,
        type: "multi_select",
        questionNumber: n,
        questionText: q.questionText,
        options: multiOptionsFromObject(q.options),
        correctAnswer: splitDigits(q.correctAnswer),
        imagePath: imagePathFromField(q.image),
        source: src,
        isActive: true,
      });
    } else {
      throw new Error(`Невідомий type у №${n}`);
    }
  }

  out.sort((a, b) => a.questionNumber - b.questionNumber);
  return out;
}

const bank = transform();
fs.writeFileSync(OUT, JSON.stringify(bank, null, 2) + "\n", "utf8");
console.log("Wrote", OUT, "questions:", bank.length);
