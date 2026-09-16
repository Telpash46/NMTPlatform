const fs = require("fs");
const path = require("path");

let cache = null;

/**
 * Скидає кеш (наприклад після правок JSON без перезапуску процесу).
 */
function clearVariant2QuestionBankCache() {
  cache = null;
}

/**
 * Усі JSON з data/question_bank_variant2/ з явним полем id (english_v2_1, math_v2_2, …).
 * Використовується в getQuestions для variant 2: злиття з Mongo та підстановка images / imagePath з файлів.
 * @param {{ forceReload?: boolean }} opts — якщо forceReload: true, читає файли з диска щоразу (актуальні правки без рестарту).
 */
function loadVariant2QuestionBankById(opts) {
  const forceReload = opts && opts.forceReload === true;
  if (!forceReload && cache) return cache;
  const map = new Map();
  const dir = path.join(__dirname, "../data/question_bank_variant2");
  if (!fs.existsSync(dir)) {
    cache = map;
    return map;
  }
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    let arr;
    try {
      const raw = fs.readFileSync(path.join(dir, file), "utf8");
      arr = JSON.parse(raw);
    } catch (e) {
      console.warn(`[variant2-bank] пропуск ${file}:`, e.message);
      continue;
    }
    if (!Array.isArray(arr)) continue;
    for (const q of arr) {
      if (q && q.id != null) map.set(String(q.id), q);
    }
  }
  cache = map;
  return map;
}

module.exports = { loadVariant2QuestionBankById, clearVariant2QuestionBankCache };
