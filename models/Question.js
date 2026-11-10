const mongoose = require("mongoose");

const optionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    text: { type: String, default: "" },
    /** Шлях до зображення варіанта (наприклад історія: плакати на бланку). */
    image: { type: String, default: null },
    /** HTML-фрагмент для відображення варіанта (контрольований банк). */
    html: { type: String, default: null },
  },
  { _id: false }
);

const sourceSchema = new mongoose.Schema(
  {
    file: { type: String, required: true, trim: true },
    variant: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const subQuestionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    question: { type: String, required: true },
    correctAnswer: { type: String, default: "" },
  },
  { _id: false }
);

const questionSchema = new mongoose.Schema(
  {
    id: {
      type: String,
      required: true,
      trim: true,
    },
    subject: {
      type: String,
      required: true,
      enum: [
        "ukr_language",
        "math",
        "history",
        "english",
        "physics",
        "chemistry",
        "ukr_literature",
        "geography",
        "biology",
      ],
      index: true,
    },
    /**
     * Варіант бланка НМТ (день 1 / день 2). Унікальність питання: subject + variant + questionNumber.
     */
    variant: {
      type: Number,
      required: true,
      default: 1,
      // 1 і 2 — вбудовані бланки; 3+ — варіанти, створені в адмінці
      validate: {
        validator: (v) => Number.isInteger(v) && v >= 1 && v <= 999,
        message: "variant must be an integer from 1 to 999",
      },
      index: true,
    },
    block: {
      type: Number,
      required: true,
      enum: [1, 2],
      index: true,
    },
    type: {
      type: String,
      required: true,
      enum: [
        "single_choice",
        "number",
        "open_numeric",
        "matching",
        "cloze_matching",
        "sequence",
        "multi_select",
        "structured_open",
      ],
      index: true,
    },
    questionNumber: { type: Number, required: true, index: true },
    /** Номер task у бланку (наприклад англійська 1–6). */
    task: { type: Number, default: undefined },
    questionText: { type: String, required: true },
    /** Другий абзац умови після основного зображення (наприклад хімія 18). */
    questionTextAfterImage: { type: String, default: undefined },
    /** Якщо true — questionText і questionTextAfterImage містять HTML (наприклад &lt;strong&gt;). */
    questionStemUseHtml: { type: Boolean, default: undefined },
    /** Альтернативний текст питання з HTML (якщо задано — UI рендерить як HTML). */
    htmlText: { type: String, default: undefined },
    instructionHtml: { type: String, default: undefined },
    /** Укр. літ.: спільний вступ і текст твору перед завданнями 16–20 (HTML). */
    literatureIntroHtml: { type: String, default: undefined },
    literaturePassageHtml: { type: String, default: undefined },
    images: { type: [String], default: undefined },
    /** matching: сітка А–Д замість select (ukr_language 26–30). */
    matchLayout: { type: String, default: undefined },
    options: {
      type: [optionSchema],
      default: [],
    },
    leftItems: {
      type: [optionSchema],
      default: null,
    },
    rightItems: {
      type: [optionSchema],
      default: null,
    },
    /** Порядок елементів (sequence): ключі A, B, C… */
    items: {
      type: [optionSchema],
      default: null,
    },
    correctAnswer: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    imagePath: { type: String, default: null },
    /** Відкрита числова відповідь: одиниця виміру (наприклад «мкДж», «м»), якщо задана в банку. */
    unit: { type: String, default: "" },
    /** Англійська (task 4): текст з пропусками (дублює зображення для пошуку / доступності) */
    textBody: { type: String, default: undefined },
    /** Англійська: cloze — масив рядків A–H або об'єктів { key, text } */
    choices: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    taskGroup: { type: String, default: undefined },
    /** Дубль / alias до taskGroup для групового рендеру (англійська). */
    groupKey: { type: String, default: undefined },
    /** single_choice: radio (за замовчуванням) або dropdown (англ. Task 5–6). */
    inputStyle: { type: String, default: undefined },
    /** single_choice: компактний ряд латинських літер A–H (англ. Task 1, 3). */
    choicePresentation: { type: String, default: undefined },
    questionRange: { type: [Number], default: undefined },
    /** Метадані для майбутнього оцінювання (наприклад structured_open). */
    scoring: { type: mongoose.Schema.Types.Mixed, default: undefined },
    /** Хімія: структуроване завдання з підпитаннями (ключ → відповідь у сесії). */
    subQuestions: { type: [subQuestionSchema], default: undefined },
    source: { type: sourceSchema, required: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

questionSchema.index({ id: 1, subject: 1, variant: 1 }, { unique: true });
questionSchema.index({ subject: 1, variant: 1, block: 1, questionNumber: 1 });
questionSchema.index({ subject: 1, variant: 1, type: 1 });

questionSchema.pre("validate", function () {
  if (this.type === "single_choice") {
    if (!this.options || this.options.length === 0) {
      throw new Error("single_choice questions must have at least one option");
    }
    this.leftItems = null;
    this.rightItems = null;
    this.items = null;
  } else if (this.type === "number" || this.type === "open_numeric") {
    this.leftItems = null;
    this.rightItems = null;
    this.items = null;
  } else if (this.type === "structured_open") {
    if (!Array.isArray(this.subQuestions) || this.subQuestions.length === 0) {
      throw new Error("structured_open questions must have non-empty subQuestions");
    }
    if (!Array.isArray(this.options)) {
      this.options = [];
    }
    if (this.options.length !== 0) {
      throw new Error("structured_open questions must have an empty options array");
    }
    this.leftItems = null;
    this.rightItems = null;
    this.items = null;
  } else if (this.type === "matching") {
    if (!this.leftItems || this.leftItems.length === 0 || !this.rightItems || this.rightItems.length === 0) {
      throw new Error("matching questions must have non-empty leftItems and rightItems");
    }
    if (!this.options) {
      this.options = [];
    }
    this.items = null;
  } else if (this.type === "cloze_matching") {
    if (!Array.isArray(this.options)) {
      this.options = [];
    }
    if (this.options.length !== 0) {
      throw new Error("cloze_matching questions must have an empty options array");
    }
    if (!Array.isArray(this.choices) || this.choices.length === 0) {
      throw new Error("cloze_matching questions must have non-empty choices");
    }
    this.leftItems = null;
    this.rightItems = null;
    this.items = null;
  } else if (this.type === "sequence") {
    if (!Array.isArray(this.options)) {
      this.options = [];
    }
    if (this.options.length !== 0) {
      throw new Error("sequence questions must have an empty options array");
    }
    if (!Array.isArray(this.items) || this.items.length === 0) {
      throw new Error("sequence questions must have non-empty items");
    }
    this.leftItems = null;
    this.rightItems = null;
  } else if (this.type === "multi_select") {
    if (!this.options || this.options.length === 0) {
      throw new Error("multi_select questions must have at least one option");
    }
    this.leftItems = null;
    this.rightItems = null;
    this.items = null;
  }
});

module.exports = mongoose.model("Question", questionSchema);
