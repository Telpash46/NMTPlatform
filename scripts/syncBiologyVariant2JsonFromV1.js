/**
 * Копіює data/question_bank/biology.json → data/question_bank_variant2/biology_variant_2.json
 * з полями variant: 2 та source для варіанту 2 (ідентичний вміст питань, щоб getQuestions не розходився).
 *
 *   node scripts/syncBiologyVariant2JsonFromV1.js
 */

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../data/question_bank/biology.json");
const OUT = path.join(__dirname, "../data/question_bank_variant2/biology_variant_2.json");

function main() {
  const raw = fs.readFileSync(SRC, "utf8").trim();
  const list = JSON.parse(raw);
  if (!Array.isArray(list)) {
    throw new Error("Очікувався масив у biology.json");
  }
  const out = list.map((q) => {
    if (!q || typeof q !== "object") return q;
    return {
      ...q,
      variant: 2,
      source: {
        file: "biology_variant_2.json",
        variant: "Біологія НМТ, варіант 2",
      },
    };
  });
  const dir = path.dirname(OUT);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log("[syncBiologyVariant2Json] OK", out.length, "питань →", OUT);
}

try {
  main();
} catch (e) {
  console.error("[syncBiologyVariant2Json]", e.message || e);
  process.exit(1);
}
