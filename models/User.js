const mongoose = require("mongoose");
const { hashPassword, isPasswordHash } = require("../helpers/passwords");
const { encryptPassword } = require("../helpers/passwordVault");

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
    /** Зашифрована копія пароля для показу адміністратору (див. helpers/passwordVault.js); на вхід не впливає. */
    passwordEnc: { type: String, default: "", select: false },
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

userSchema.pre("save", async function hashUserPassword() {
  if (this.isModified("password") && !isPasswordHash(this.password)) {
    const plain = this.password;
    this.passwordEnc = await encryptPassword(plain);
    this.password = await hashPassword(plain);
  }
});

userSchema.set("toJSON", {
  virtuals: true,
  transform(_doc, ret) {
    ret.id = ret._id.toString();
    delete ret._id;
    delete ret.__v;
    delete ret.password;
    delete ret.passwordEnc;
    ret.username = ret.login;
    if (ret.role == null || String(ret.role).trim() === "") ret.role = "student";
    return ret;
  },
});

userSchema.index({ createdAt: -1, _id: -1 });
userSchema.plugin(require("../helpers/adminStats").statsInvalidationPlugin);

module.exports = mongoose.model("User", userSchema);
