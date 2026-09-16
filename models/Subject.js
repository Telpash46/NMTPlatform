const mongoose = require("mongoose");

const subjectSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    day: { type: Number, required: true, enum: [1, 2] },
    isRequired: { type: Boolean, required: true, default: false },
  },
  { timestamps: true }
);

subjectSchema.index({ name: 1 }, { unique: true });

module.exports = mongoose.model("Subject", subjectSchema);
