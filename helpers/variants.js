/**
 * Номер варіанта тесту. 1 і 2 — вбудовані бланки, 3+ — варіанти, створені в адмінці («Створення тестів»).
 */
const BUILTIN_VARIANTS = [1, 2];
const MAX_VARIANT_NUMBER = 999;

function isValidVariantNumber(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_VARIANT_NUMBER;
}

/** Будь-яке некоректне значення трактується як варіант 1 (як і раніше). */
function normalizeVariantNumber(v) {
  return isValidVariantNumber(v) ? Number(v) : 1;
}

function isBuiltinVariant(v) {
  return BUILTIN_VARIANTS.includes(Number(v));
}

module.exports = {
  BUILTIN_VARIANTS,
  MAX_VARIANT_NUMBER,
  isValidVariantNumber,
  normalizeVariantNumber,
  isBuiltinVariant,
};
