const ExamSettings = require("../models/ExamSettings");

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

module.exports = {
  getTestingOpen,
  setTestingOpen,
  STAGE1_ACCESS_CODE,
  STAGE2_ACCESS_CODE,
};
