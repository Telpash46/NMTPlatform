const mongoose = require("mongoose");

/** Одна запис: чи дозволено учням вхід і старт сесії (singleton _id). */
const examSettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "singleton" },
    testingOpen: { type: Boolean, default: false },
    /** Варіант бланка для учнів: обирає адміністратор у «Доступ учнів», учень змінити не може. */
    studentVariant: { type: Number, min: 1, max: 999, default: 1 },
    /** Коди доступу до етапів; порожньо — діє значення з env / типове (див. helpers/examAccess). */
    stage1Code: { type: String, default: "" },
    stage2Code: { type: String, default: "" },
    /** «Розбір помилок»: поки тестування закрите, учні можуть увійти й переглянути свої помилки. */
    reviewOpen: { type: Boolean, default: false },
  },
  { collection: "examsettings" }
);

module.exports = mongoose.model("ExamSettings", examSettingsSchema);
