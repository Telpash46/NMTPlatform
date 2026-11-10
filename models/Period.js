const mongoose = require("mongoose");

/** Навчальний рік + сесія (наприклад, «2025/2026» — «Основна сесія»). До періоду належать учні та результати. */
const periodSchema = new mongoose.Schema(
  {
    year: { type: String, required: true, trim: true }, // «2025/2026»
    name: { type: String, required: true, trim: true }, // «Основна сесія»
    /** Поточний період: за замовчуванням в адмінці, для імпорту та нових сесій учнів без періоду. */
    isCurrent: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "periods" }
);

periodSchema.index({ year: 1, name: 1 }, { unique: true });

module.exports = mongoose.model("Period", periodSchema);
