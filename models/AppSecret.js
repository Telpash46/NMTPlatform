const mongoose = require("mongoose");

/** Службові секрети сервера (напр. ключ підпису сесій адмінки), щоб не залежати від env. */
const appSecretSchema = new mongoose.Schema(
  {
    _id: { type: String },
    value: { type: String, required: true },
  },
  { collection: "appsecrets" }
);

module.exports = mongoose.model("AppSecret", appSecretSchema);
