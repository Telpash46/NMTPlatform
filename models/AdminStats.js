const mongoose = require("mongoose");

/** Singleton: заздалегідь пораховані лічильники адмін-панелі + ревізія даних. */
const adminStatsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "singleton" },
    rev: { type: Number, default: 0 }, // збільшується при будь-якій зміні користувачів/сесій
    computedRev: { type: Number, default: -1 }, // для якої ревізії пораховано stats
    stats: { type: mongoose.Schema.Types.Mixed, default: null },
    computedAt: { type: Date, default: null },
  },
  { collection: "adminstats" }
);

module.exports = mongoose.model("AdminStats", adminStatsSchema);
