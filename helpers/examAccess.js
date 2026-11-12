const ExamSettings = require("../models/ExamSettings");
const { normalizeVariantNumber } = require("./variants");

/** Типові коди: діють, доки адміністратор не задасть свої в «Доступ учнів». */
const DEFAULT_STAGE1_CODE = String(process.env.NMT_STAGE1_CODE || "79256").trim();
const DEFAULT_STAGE2_CODE = String(process.env.NMT_STAGE2_CODE || "28047").trim();

const ACCESS_CODE_RE = /^[A-Za-z0-9]{4,20}$/;

function isValidAccessCode(code) {
  return typeof code === "string" && ACCESS_CODE_RE.test(code);
}

/** Чинні коди етапів: з бази (задані в адмінці), інакше типові. */
async function getAccessCodes() {
  const doc = await ExamSettings.findById("singleton").lean();
  const s1 = String((doc && doc.stage1Code) || "").trim();
  const s2 = String((doc && doc.stage2Code) || "").trim();
  return {
    stage1Code: s1 || DEFAULT_STAGE1_CODE,
    stage2Code: s2 || DEFAULT_STAGE2_CODE,
  };
}

/** Змінює лише передані коди (значення вже перевірені isValidAccessCode). */
async function setAccessCodes({ stage1Code, stage2Code }) {
  const set = {};
  if (stage1Code !== undefined) set.stage1Code = stage1Code;
  if (stage2Code !== undefined) set.stage2Code = stage2Code;
  if (!Object.keys(set).length) return;
  await ExamSettings.findOneAndUpdate(
    { _id: "singleton" },
    { $set: set },
    { upsert: true, setDefaultsOnInsert: true }
  );
}

async function getTestingOpen() {
  const doc = await ExamSettings.findById("singleton").lean();
  return !!(doc && doc.testingOpen);
}

async function setTestingOpen(open) {
  await ExamSettings.findOneAndUpdate(
    { _id: "singleton" },
    { $set: { testingOpen: !!open } },
    { upsert: true, setDefaultsOnInsert: true }
  );
}

/** «Розбір помилок» увімкнено адміністратором (діє лише поки тестування закрите). */
async function getReviewOpen() {
  const doc = await ExamSettings.findById("singleton").lean();
  return !!(doc && doc.reviewOpen);
}

async function setReviewOpen(open) {
  await ExamSettings.findOneAndUpdate(
    { _id: "singleton" },
    { $set: { reviewOpen: !!open } },
    { upsert: true, setDefaultsOnInsert: true }
  );
}

/** Варіант, у який входять учні (1, 2 або створений в адмінці) — задає адміністратор. */
async function getStudentVariant() {
  const doc = await ExamSettings.findById("singleton").lean();
  return normalizeVariantNumber(doc && doc.studentVariant);
}

async function setStudentVariant(variant) {
  await ExamSettings.findOneAndUpdate(
    { _id: "singleton" },
    { $set: { studentVariant: normalizeVariantNumber(variant) } },
    { upsert: true, setDefaultsOnInsert: true }
  );
}

module.exports = {
  getTestingOpen,
  setTestingOpen,
  getReviewOpen,
  setReviewOpen,
  getStudentVariant,
  setStudentVariant,
  getAccessCodes,
  setAccessCodes,
  isValidAccessCode,
};
