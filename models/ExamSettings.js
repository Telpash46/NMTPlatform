const mongoose = require("mongoose");

/** Одна запис: чи дозволено учням вхід і старт сесії (singleton _id). */
const examSettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "singleton" },
    testingOpen: { type: Boolean, default: false },
  },
  { collection: "examsettings" }
);

module.exports = mongoose.model("ExamSettings", examSettingsSchema);
