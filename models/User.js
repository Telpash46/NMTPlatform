const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const BCRYPT_ROUNDS = 10;

function isStudentDoc() {
  const role = String(this.role || "student").trim().toLowerCase();
  return role === "student";
}

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // прізвище та клас обов'язкові лише для учнів (у адміністраторів їх немає)
    surname: { type: String, required: isStudentDoc, default: "", trim: true },
    class: { type: String, required: isStudentDoc, default: "", trim: true },
    login: { type: String, required: true, unique: true, trim: true, lowercase: true },
    password: { type: String, required: true },
    electiveSubject: { type: String, default: "", trim: true },
    /** За замовчуванням учень; не student — службовий режим (див. helpers/accountFlags). */
    role: { type: String, default: "student", trim: true, lowercase: true },
    /** Деактивовані облікові записи не можуть увійти. */
    isActive: { type: Boolean, default: true },
    /** Для міграції з JSON (users.json id / results_admin userId). */
    legacyUserId: { type: Number, sparse: true, unique: true },
    /** Навчальний рік / сесія, до якої належить обліковий запис. */
    periodId: { type: mongoose.Schema.Types.ObjectId, ref: "Period", default: null, index: true },
  },
  { timestamps: true }
);

userSchema.pre("save", async function hashPassword() {
  if (!this.isModified("password")) return;
  const pw = String(this.password || "");
  if (!pw) return;
  // Skip already-hashed values (bcrypt hashes start with $2)
  if (pw.startsWith("$2a$") || pw.startsWith("$2b$") || pw.startsWith("$2y$")) return;
  this.password = await bcrypt.hash(pw, BCRYPT_ROUNDS);
});

userSchema.methods.comparePassword = async function comparePassword(candidate) {
  const pw = String(candidate ?? "");
  const stored = String(this.password || "");
  if (!stored) return false;
  if (stored.startsWith("$2a$") || stored.startsWith("$2b$") || stored.startsWith("$2y$")) {
    return bcrypt.compare(pw, stored);
  }
  // Legacy plain-text fallback (will be re-hashed on next save/login update flow)
  return pw === stored;
};

userSchema.set("toJSON", {
  virtuals: true,
  transform(_doc, ret) {
    ret.id = ret._id.toString();
    delete ret._id;
    delete ret.__v;
    delete ret.password;
    ret.username = ret.login;
    if (ret.role == null || String(ret.role).trim() === "") ret.role = "student";
    return ret;
  },
});

userSchema.index({ createdAt: -1, _id: -1 });
userSchema.plugin(require("../helpers/adminStats").statsInvalidationPlugin);

module.exports = mongoose.model("User", userSchema);
