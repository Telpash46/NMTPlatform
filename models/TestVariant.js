const mongoose = require("mongoose");

/** Варіант тесту, створений адміністратором вручну (номери 3+; 1 і 2 — вбудовані бланки). */
const testVariantSchema = new mongoose.Schema(
  {
    number: { type: Number, required: true, unique: true, min: 3 },
    title: { type: String, default: "", trim: true, maxlength: 120 },
    description: { type: String, default: "", trim: true, maxlength: 500 },
    /** Тумблер: у варіанті використовуються питання лише одного (довільного) предмета. */
    singleSubjectMode: { type: Boolean, default: false },
    /** Slug предмета для однопредметного режиму (будь-який зі списку предметів). */
    singleSubject: { type: String, default: "", trim: true },
  },
  { timestamps: true, versionKey: false, collection: "testvariants" }
);

module.exports = mongoose.model("TestVariant", testVariantSchema);
