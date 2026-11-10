const mongoose = require("mongoose");

/** Одна запис: чи дозволено учням вхід і старт сесії (singleton _id). */
const examSettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "singleton" },
    testingOpen: { type: Boolean, default: false },
    /** Варіант бланка для учнів: обирає адміністратор у «Доступ учнів», учень змінити не може. */
    studentVariant: { type: Number, min: 1, max: 999, default: 1 },
  },
  { collection: "examsettings" }
);

module.exports = mongoose.model("ExamSettings", examSettingsSchema);
