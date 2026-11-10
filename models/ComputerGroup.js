const mongoose = require("mongoose");

/** Група комп'ютерів (наприклад, кабінет): для фільтра в адмінці та керування таймером окремо для групи. */
const computerGroupSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: "computer_groups" }
);

module.exports = mongoose.model("ComputerGroup", computerGroupSchema);
