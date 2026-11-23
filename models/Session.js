const mongoose = require("mongoose");

const sessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    electiveSubjectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Subject",
      required: true,
    },
    status: {
      type: String,
      required: true,
      enum: ["active", "finished"],
      default: "active",
    },
    isFinished: { type: Boolean, default: false },
    /** Номер комп'ютера, з якого учень почав тест. */
    computerNumber: { type: String, default: "" },
    /** Кількість питань у сесії (щоб показувати прогрес без читання масиву питань). */
    questionsTotal: { type: Number, default: 0 },
    /** Навчальний рік / сесія (береться з облікового запису учня на момент старту). */
    periodId: { type: mongoose.Schema.Types.ObjectId, ref: "Period", default: null },
    startedAt: { type: Date, required: true, default: Date.now },
    finishedAt: { type: Date, default: null },
    currentBlock: { type: Number, required: true, default: 1 },
    /** Варіант бланка НМТ (1 — день 1, 2 — день 2). Якщо не задано — трактується як 1. */
    variant: { type: Number, default: 1, min: 1, max: 999 },
    /** Знімок однопредметного варіанта: тільки питання цього предмета й тільки цього варіанта. */
    singleSubjectMode: { type: Boolean, default: false },
    singleSubject: { type: String, default: "" },
    answers: {
      type: Map,
      of: String,
      default: () => new Map(),
    },
    /** Ручная отметка админа: вопрос проверен вручную (questionId -> "1"/"0"). */
    manualReview: {
      type: Map,
      of: String,
      default: () => new Map(),
    },
    /** Знімок питань з банку (merged JSON) для поточного UI. */
    questions: { type: [mongoose.Schema.Types.Mixed], default: [] },
    durationMinutes: { type: Number, default: 120 },
    /** Для учнівських сесій: дедлайн 1-го блоку (120 хв від старту). У службових — null. */
    block1EndsAt: { type: Date, default: null },
    /** Дедлайн 2-го блоку; виставляється при переході на етап 2. */
    block2EndsAt: { type: Date, default: null },
    /** Коли таймер цієї сесії останній раз змінено з адмінки. */
    timerUpdatedAt: { type: Date, default: null },
    /** Сесію призупинено адміністратором (з цього моменту відлік часу стоїть); null — сесія йде. */
    pausedAt: { type: Date, default: null },
    /** Між етапами: перерва (сесія в БД активна). */
    inBreak: { type: Boolean, default: false },
    /** Звіт для адмінки після finish або імпорту. */
    adminReport: { type: mongoose.Schema.Types.Mixed, default: null },
    /** Дубль subjectResults для швидкого доступу / імпорту. */
    subjectResults: { type: mongoose.Schema.Types.Mixed, default: null },
    /** Нова модель скорингу (backend-only). */
    scores: { type: mongoose.Schema.Types.Mixed, default: null },
    maxScores: { type: mongoose.Schema.Types.Mixed, default: null },
    scoringBreakdown: { type: mongoose.Schema.Types.Mixed, default: null },
    importMeta: {
      legacySessionId: { type: mongoose.Schema.Types.Mixed, default: null },
      source: { type: String, default: null },
    },
    /** Вихід з повноекранного режиму під час тесту (інкремент на бекенді). */
    fullscreenExitCount: { type: Number, default: 0 },
    /** Сесію анульовано (наприклад, повторний вихід з fullscreen). */
    annulled: { type: Boolean, default: false },
  },
  { timestamps: true }
);

sessionSchema.index({ status: 1, finishedAt: -1 });
sessionSchema.index({ status: 1, finishedAt: -1, _id: -1 });
sessionSchema.index({ periodId: 1, status: 1, finishedAt: -1, _id: -1 });
sessionSchema.index({ status: 1, startedAt: -1, _id: -1 });
sessionSchema.index({ status: 1, startedAt: -1 });

sessionSchema.set("toJSON", {
  virtuals: true,
  transform(_doc, ret) {
    ret.id = ret._id.toString();
    ret.userId =
      ret.userId && ret.userId.toString
        ? ret.userId.toString()
        : ret.userId;
    if (ret.electiveSubjectId && ret.electiveSubjectId.toString) {
      ret.electiveSubjectId = ret.electiveSubjectId.toString();
    }
    delete ret._id;
    delete ret.__v;
    if (ret.answers instanceof Map) {
      ret.answers = Object.fromEntries(ret.answers);
    }
    if (ret.startedAt instanceof Date) {
      ret.startedAt = ret.startedAt.toISOString();
    }
    if (ret.finishedAt instanceof Date) {
      ret.finishedAt = ret.finishedAt.toISOString();
    }
    return ret;
  },
});

sessionSchema.plugin(require("../helpers/adminStats").statsInvalidationPlugin);
sessionSchema.plugin(require("../helpers/realtime").realtimeSessionPlugin);

module.exports = mongoose.model("Session", sessionSchema);
