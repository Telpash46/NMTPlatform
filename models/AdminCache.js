const mongoose = require("mongoose");

/** Серверний кеш готових відповідей адмінки; дійсний, поки збігається ревізія даних (AdminStats.rev). */
const adminCacheSchema = new mongoose.Schema(
  {
    _id: { type: String }, // "<префікс>:<хеш параметрів>"
    rev: { type: Number, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, default: null },
    at: { type: Date, default: Date.now, index: { expireAfterSeconds: 86400 } }, // зайве чистимо через добу
  },
  { collection: "admincache" }
);

module.exports = mongoose.model("AdminCache", adminCacheSchema);
