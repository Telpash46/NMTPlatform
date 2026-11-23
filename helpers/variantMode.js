/**
 * Режим «один предмет» для варіанта тесту.
 * Зберігається безпосередньо у TestVariant, щоб кожен варіант мав власний тумблер.
 */
const TestVariant = require("../models/TestVariant");
const { SUBJECT_SLUG_TO_DISPLAY } = require("./subjectSlugs");
const { normalizeVariantNumber } = require("./variants");

/** Блок предмету в структурі НМТ: укр. мова/математика — день 1, решта — день 2. */
function blockForSubject(slug) {
  return slug === "ukr_language" || slug === "math" ? 1 : 2;
}

function isValidSubjectSlug(slug) {
  return Object.prototype.hasOwnProperty.call(SUBJECT_SLUG_TO_DISPLAY, String(slug || ""));
}

const REQUIRED_SUBJECTS = ["ukr_language", "math", "history"];

/** Тривалість етапу (або всього однопредметного тесту) за замовчуванням, хвилини. */
const DEFAULT_TIMER_MINUTES = 120;
const MIN_TIMER_MINUTES = 1;
const MAX_TIMER_MINUTES = 360;

function validTimerMinutes(n) {
  return Number.isInteger(n) && n >= MIN_TIMER_MINUTES && n <= MAX_TIMER_MINUTES;
}

/** Варіант готовий до призначення учням: в режимі одного предмету досить питань лише з нього. */
function isVariantReady(row) {
  if (!row) return false;
  if (row.singleSubjectMode) {
    return !!(row.singleSubject && row.counts && Number(row.counts[row.singleSubject]) > 0);
  }
  if (row.builtin) return true;
  return REQUIRED_SUBJECTS.every((s) => row.counts && Number(row.counts[s]) > 0);
}

/**
 * @returns {{variant:number, singleSubjectMode:boolean, singleSubject:string|null, block:number|null, timerMinutes:number}}
 */
async function getVariantMode(rawVariant) {
  const variant = normalizeVariantNumber(rawVariant);
  const base = {
    variant,
    singleSubjectMode: false,
    singleSubject: null,
    block: null,
    timerMinutes: DEFAULT_TIMER_MINUTES,
  };
  const doc = await TestVariant.findOne({ number: variant })
    .select("singleSubjectMode singleSubject timerMinutes")
    .lean();
  if (!doc) return base;

  const configured = Number(doc.timerMinutes);
  const timerMinutes = validTimerMinutes(configured) ? configured : DEFAULT_TIMER_MINUTES;
  base.timerMinutes = timerMinutes;
  if (!doc.singleSubjectMode) return base;

  const slug = String(doc.singleSubject || "").trim();
  if (!isValidSubjectSlug(slug)) {
    // Некоректно налаштований варіант не повинен ламати збірку — працюємо як звичайний.
    return { ...base, singleSubjectMode: false, singleSubject: null, block: null };
  }
  return {
    variant,
    singleSubjectMode: true,
    singleSubject: slug,
    block: blockForSubject(slug),
    timerMinutes,
  };
}

/** Час таймера для варіанта: окреме поле в конструкторі тестів. */
function parseTimerMinutes(body, current) {
  const raw = body && body.timerMinutes;
  if (raw === undefined || raw === null || raw === "") {
    const configured = Number(current && current.timerMinutes);
    return {
      timerMinutes: validTimerMinutes(configured) ? configured : DEFAULT_TIMER_MINUTES,
    };
  }
  const n = Number(raw);
  if (!validTimerMinutes(n)) {
    return {
      error: `Час тесту має бути цілим числом від ${MIN_TIMER_MINUTES} до ${MAX_TIMER_MINUTES} хвилин`,
    };
  }
  return { timerMinutes: n };
}

/** Нормалізація тіла запиту для створення/оновлення варіанта. */
function parseVariantMode(body, current) {
  const raw = body || {};
  const enabled =
    raw.singleSubjectMode === true ||
    raw.singleSubjectMode === "true" ||
    raw.singleSubjectMode === 1 ||
    raw.singleSubjectMode === "1";
  const hadMode = !!(current && current.singleSubjectMode);
  const explicitlyDisabled =
    raw.singleSubjectMode === false ||
    raw.singleSubjectMode === "false" ||
    raw.singleSubjectMode === 0 ||
    raw.singleSubjectMode === "0";

  // Якщо поле не передано — лишаємо поточне значення (PATCH змінює лише передане).
  const mode = raw.singleSubjectMode === undefined && current ? hadMode : enabled;
  if (!mode && raw.singleSubject === undefined && !explicitlyDisabled) {
    return { singleSubjectMode: hadMode, singleSubject: (current && current.singleSubject) || "" };
  }
  if (!mode) return { singleSubjectMode: false, singleSubject: "" };

  const slug = String(
    raw.singleSubject !== undefined && raw.singleSubject !== null
      ? raw.singleSubject
      : current && current.singleSubject
  ).trim();
  if (!isValidSubjectSlug(slug)) {
    return { error: "Оберіть предмет для однопредметного варіанта" };
  }
  return { singleSubjectMode: true, singleSubject: slug };
}

module.exports = {
  REQUIRED_SUBJECTS,
  DEFAULT_TIMER_MINUTES,
  MIN_TIMER_MINUTES,
  MAX_TIMER_MINUTES,
  blockForSubject,
  isValidSubjectSlug,
  isVariantReady,
  getVariantMode,
  parseVariantMode,
  parseTimerMinutes,
};
