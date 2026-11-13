const mongoose = require("mongoose");

/** Зображення, завантажені в конструкторі тестів. Ключ — SHA-256 вмісту, тому дублікати не зберігаються. */
const uploadedImageSchema = new mongoose.Schema(
  {
    hash: { type: String, required: true, unique: true },
    contentType: { type: String, required: true },
    size: { type: Number, required: true },
    data: { type: Buffer, required: true },
    originalName: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.models.UploadedImage || mongoose.model("UploadedImage", uploadedImageSchema);
