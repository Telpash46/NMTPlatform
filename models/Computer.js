const mongoose = require("mongoose");

/** Комп'ютер (робоче місце) у кабінеті: номер вводиться на сторінці входу й запам'ятовується в localStorage. */
const computerSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true, trim: true }, // «5», «12», «A3»
    note: { type: String, default: "", trim: true },
    /** Заблокований комп'ютер не може увійти й почати тест. */
    blocked: { type: Boolean, default: false },
    firstSeenAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: null },
    lastIp: { type: String, default: "" },
    lastUserAgent: { type: String, default: "" },
    lastPage: { type: String, default: "" }, // login | test
    lastLogin: { type: String, default: "" },
    lastUserName: { type: String, default: "" },
    lastSessionId: { type: String, default: "" },
  },
  { collection: "computers" }
);

module.exports = mongoose.model("Computer", computerSchema);
