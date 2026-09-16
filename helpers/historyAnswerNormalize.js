/**
 * Нормалізація відповідей лише для предмету «Історія України»:
 * NBSP → пробіл, trim по краях; для об'єктів відповідності — trim ключів і рядкових значень.
 */

function normalizeHistoryString(value) {
  return String(value ?? "")
    .replace(/\u00A0/g, " ")
    .trim();
}

function normalizeHistoryMatchObject(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const nk = normalizeHistoryString(k);
    if (!nk) continue;
    out[nk] = typeof v === "string" ? normalizeHistoryString(v) : v;
  }
  return out;
}

function historySingleChoiceEqual(userAnswer, correct) {
  return normalizeHistoryString(userAnswer) === normalizeHistoryString(correct);
}

function historyMatchRecordsEqual(userAnswer, correctAnswer) {
  if (
    typeof userAnswer !== "object" ||
    userAnswer === null ||
    Array.isArray(userAnswer) ||
    typeof correctAnswer !== "object" ||
    correctAnswer === null ||
    Array.isArray(correctAnswer)
  ) {
    return false;
  }
  const u = normalizeHistoryMatchObject(userAnswer);
  const c = normalizeHistoryMatchObject(correctAnswer);
  const userKeys = Object.keys(u).sort();
  const correctKeys = Object.keys(c).sort();
  if (userKeys.length !== correctKeys.length) return false;
  for (let i = 0; i < userKeys.length; i += 1) {
    if (userKeys[i] !== correctKeys[i]) return false;
    const key = userKeys[i];
    if (normalizeHistoryString(u[key]) !== normalizeHistoryString(c[key])) return false;
  }
  return true;
}

function historySequenceEqual(userArr, correctArr) {
  if (!Array.isArray(userArr) || !Array.isArray(correctArr)) return false;
  if (userArr.length !== correctArr.length) return false;
  for (let i = 0; i < userArr.length; i += 1) {
    if (normalizeHistoryString(userArr[i]) !== normalizeHistoryString(correctArr[i])) return false;
  }
  return true;
}

function historyMultiSelectEqual(userAnswer, correct) {
  if (!Array.isArray(userAnswer) || !Array.isArray(correct)) return false;
  if (userAnswer.length !== correct.length) return false;
  const u = [...userAnswer].map((x) => normalizeHistoryString(x)).sort();
  const c = [...correct].map((x) => normalizeHistoryString(x)).sort();
  return u.every((v, i) => v === c[i]);
}

module.exports = {
  normalizeHistoryString,
  normalizeHistoryMatchObject,
  historySingleChoiceEqual,
  historyMatchRecordsEqual,
  historySequenceEqual,
  historyMultiSelectEqual,
};
