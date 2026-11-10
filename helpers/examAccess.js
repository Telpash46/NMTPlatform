const ExamSettings = require("../models/ExamSettings");
const { normalizeVariantNumber } = require("./variants");

const STAGE1_ACCESS_CODE = String(process.env.NMT_STAGE1_CODE || "79256").trim();
const STAGE2_ACCESS_CODE = String(process.env.NMT_STAGE2_CODE || "28047").trim();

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
  getStudentVariant,
  setStudentVariant,
  STAGE1_ACCESS_CODE,
  STAGE2_ACCESS_CODE,
};
