/**
 * Збирає банк біології для MongoDB з doc/biology_variant_<N>.json
 *
 *   node scripts/compileBiologyBank.js       → variant 1 → data/question_bank/biology.json
 *   node scripts/compileBiologyBank.js 2     → variant 2 → data/question_bank_variant2/biology_variant_2.json
 */

const fs = require("fs");
const path = require("path");

const variantNum = Number(process.argv[2]) || 1;
if (variantNum !== 1 && variantNum !== 2) {
  console.error("Очікувався варіант 1 або 2");
  process.exit(1);
}

const SRC = path.join(__dirname, `../../doc/biology_variant_${variantNum}.json`);
const OUT =
  variantNum === 1
    ? path.join(__dirname, "../data/question_bank/biology.json")
    : path.join(__dirname, "../data/question_bank_variant2/biology_variant_2.json");

/** Літери відповіді з бланку (укр. А–Д / лат. A–D) → ключі A–E для matching / single_choice */
function uaOptionToLatinLetter(ch) {
  const s = String(ch || "").trim();
  const map = {
    A: "A",
    B: "B",
    C: "C",
    D: "D",
    E: "E",
    "\u0410": "A",
    "\u0411": "B",
    "\u0412": "C",
    "\u0413": "D",
    "\u0414": "E",
  };
  if (map[s] != null) return map[s];
  if (/^[A-Ea-e]$/.test(s)) return s.toUpperCase();
  return s;
}

function singleCorrect(ca) {
  return uaOptionToLatinLetter(ca);
}

/** Рядок на кшталт «ГАДВ» → об'єкт left 1..n → латинські ключі правої колонки */
function matchingCorrectFromString(s, nLeft) {
  const raw = String(s || "").trim();
  const out = {};
  for (let i = 0; i < nLeft; i += 1) {
    const ch = raw[i];
    if (ch) out[String(i + 1)] = uaOptionToLatinLetter(ch);
  }
  return out;
}

/** Якщо в doc/biology_variant_1.json немає тексту умови — підставляємо видимий рядок (NBSP у Mongo дає порожній текст у UI після normalizeQuestion). */
const FALLBACK_STEM_SINGLE = "Оберіть одну правильну відповідь (А – Д).";
const FALLBACK_STEM_MATCH = "Установіть відповідність між позиціями 1–4 та варіантами А – Е.";
const FALLBACK_STEM_SEQ = "Встановіть правильну послідовність елементів.";

/** Ключ — questionNumber; шляхи до зображень умови (папка question_bank, префікс b). */
const STEM_IMAGES = {
  2: "/images/question_bank/b2.png",
  4: "/images/question_bank/b4.png",
  9: "/images/question_bank/b9.png",
  11: "/images/question_bank/b11.png",
  15: "/images/question_bank/b15.png",
  17: "/images/question_bank/b17.png",
  18: "/images/question_bank/b18.png",
  19: "/images/question_bank/b19.png",
  23: "/images/question_bank/b23.png",
  26: "/images/question_bank/b26b.png",
  29: "/images/question_bank/b29.png",
  30: "/images/question_bank/b30.png",
};

function main() {
  if (variantNum === 2) {
    const dir = path.dirname(OUT);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(SRC)) {
    console.error("Немає файлу:", SRC);
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(SRC, "utf8"));
  if (!Array.isArray(raw)) {
    console.error("Очікувався масив");
    process.exit(1);
  }

  const out = [];

  for (const q of raw) {
    const n = q.questionNumber;
    const rawTrim = typeof q.questionText === "string" ? q.questionText.trim() : "";
    let stemText = rawTrim;
    if (stemText === "") {
      if (q.type === "matching") stemText = FALLBACK_STEM_MATCH;
      else if (q.type === "sequence") stemText = FALLBACK_STEM_SEQ;
      else stemText = FALLBACK_STEM_SINGLE;
    }
    const base = {
      id: q.id,
      subject: "biology",
      variant: variantNum,
      block: 2,
      questionNumber: n,
      questionText: stemText,
      source: {
        file: `biology_variant_${variantNum}.json`,
        variant: `Біологія НМТ, варіант ${variantNum}`,
      },
      isActive: true,
    };

    let img =
      typeof q.stemImage === "string" && q.stemImage.trim() !== ""
        ? q.stemImage.trim()
        : STEM_IMAGES[n] || null;
    if (q.stemImage === null || q.stemImage === false) img = null;

    if (q.type === "single" || q.type === "single_choice") {
      const optsObj = q.options && typeof q.options === "object" ? q.options : {};
      const order = ["A", "\u0411", "\u0412", "\u0413"];
      const options = order.map((k) => ({
        key: uaOptionToLatinLetter(k === "A" ? "A" : k),
        text: typeof optsObj[k] === "string" ? optsObj[k] : "",
      }));
      const afterImgRaw =
        typeof q.questionTextAfterImage === "string" ? q.questionTextAfterImage.trim() : "";
      const questionStemUseHtml =
        /<[a-z/!]/i.test(stemText) || /<[a-z/!]/i.test(afterImgRaw);
      const extraStem = {};
      if (Array.isArray(q.images) && q.images.length > 0) {
        extraStem.images = q.images.map((x) => String(x || "").trim()).filter(Boolean);
      }
      out.push({
        ...base,
        type: "single_choice",
        options,
        correctAnswer: singleCorrect(q.correctAnswer),
        imagePath: img,
        ...extraStem,
        ...(questionStemUseHtml ? { questionStemUseHtml: true } : {}),
        ...(afterImgRaw ? { questionTextAfterImage: afterImgRaw } : {}),
      });
      continue;
    }

    if (q.type === "open_numeric" || q.type === "open") {
      const imgPath =
        typeof q.imagePath === "string" && q.imagePath.trim() !== ""
          ? q.imagePath.trim()
          : img;
      out.push({
        ...base,
        type: "open_numeric",
        questionText: stemText,
        correctAnswer: String(q.correctAnswer != null ? q.correctAnswer : "").trim(),
        options: [],
        imagePath: imgPath,
      });
      continue;
    }

    if (q.type === "matching") {
      const rightKeys = ["A", "B", "C", "D", "E"];
      const optOrder = ["A", "\u0411", "\u0412", "\u0413", "\u0414"];
      const optsObj = q.options && typeof q.options === "object" ? q.options : {};
      const mLeft = Array.isArray(q.matchingLeft) ? q.matchingLeft : null;
      const leftItems = [0, 1, 2, 3].map((idx) => {
        let text = " ";
        if (mLeft && mLeft[idx] != null && String(mLeft[idx]).trim() !== "") {
          text = String(mLeft[idx]);
        }
        return { key: String(idx + 1), text };
      });
      let rightItems = [];
      for (let i = 0; i < optOrder.length; i += 1) {
        const k = optOrder[i];
        const raw = optsObj[k];
        if (raw == null || String(raw).trim() === "") continue;
        rightItems.push({ key: rightKeys[rightItems.length], text: String(raw).trim() });
      }
      if (rightItems.length === 0) {
        rightItems = rightKeys.map((k) => ({ key: k, text: " " }));
      }
      const caStr = String(q.correctAnswer || "").trim();
      const correctAnswer = matchingCorrectFromString(caStr, 4);
      const matchStemHtml = /<[a-z/!]/i.test(stemText);
      out.push({
        ...base,
        type: "matching",
        matchLayout: "drag",
        leftItems,
        rightItems,
        correctAnswer,
        options: [],
        imagePath: img,
        ...(matchStemHtml ? { htmlText: stemText } : {}),
      });
      continue;
    }

    if (q.type === "sequence") {
      const digits = String(q.correctAnswer || "")
        .trim()
        .split("");
      const seqStemHtml = /<[a-z/!]/i.test(stemText);
      out.push({
        ...base,
        type: "sequence",
        items: [
          { key: "1", text: "1" },
          { key: "2", text: "2" },
          { key: "3", text: "3" },
        ],
        correctAnswer: digits,
        options: [],
        imagePath: img,
        ...(seqStemHtml ? { questionStemUseHtml: true } : {}),
      });
      continue;
    }

    console.warn("Пропуск невідомого типу", q.id, q.type);
  }

  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log("[compileBiologyBank] variant", variantNum, "OK", out.length, "→", OUT);
}

main();
