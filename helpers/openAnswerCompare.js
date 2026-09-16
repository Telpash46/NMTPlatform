/**
 * Відкрита числова відповідь: приймаємо і кому, і крапку як десятковий роздільник;
 * ігноруємо пробіли / неразривні пробіли у записі числа (наприклад «19 000»).
 */
function stripInnerSpaces(s) {
  return String(s ?? "").replace(/[\s\u00a0\u202f]+/g, "");
}

function looksLikePlainNumericToken(s) {
  const t = String(s ?? "").trim();
  if (!t) return false;
  return /^-?\d*(?:[.,]\d+|\d+)(?:[eE][+-]?\d+)?$/.test(t);
}

function openAnswersEquivalent(userRaw, correctRaw) {
  const u0 = String(userRaw ?? "").trim();
  const c0 = String(correctRaw ?? "").trim();
  if (u0 === c0) return true;

  const u = stripInnerSpaces(u0).replace(",", ".");
  const c = stripInnerSpaces(c0).replace(",", ".");
  if (u === c) return true;

  if (!looksLikePlainNumericToken(u) || !looksLikePlainNumericToken(c)) return false;

  const nu = Number(u);
  const nc = Number(c);
  return Number.isFinite(nu) && Number.isFinite(nc) && Object.is(nu, nc);
}

module.exports = { openAnswersEquivalent };
