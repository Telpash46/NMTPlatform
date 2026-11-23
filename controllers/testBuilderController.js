/**
 * «Створення тестів» в адмінці: варіанти тестів (3+) та їхні питання, створені вручну.
 * Вбудовані варіанти 1 і 2 тут лише для перегляду й копіювання — їх не редагуємо.
 */
const mongoose = require("mongoose");
const Question = require("../models/Question");
const TestVariant = require("../models/TestVariant");
const { SUBJECT_SLUG_TO_DISPLAY, subjectSlugToDisplay } = require("../helpers/subjectSlugs");
const { getStudentVariant } = require("../helpers/examAccess");
const {
  getVariantMode,
  parseVariantMode,
  parseTimerMinutes,
  isVariantReady,
  DEFAULT_TIMER_MINUTES,
} = require("../helpers/variantMode");
const {
  BUILTIN_VARIANTS,
  MAX_VARIANT_NUMBER,
  isValidVariantNumber,
  isBuiltinVariant,
} = require("../helpers/variants");
const { extractTextFromFile } = require("../helpers/documentTextExtractor");
const { normalizeImportedQuestion, parseQuestionsFromText } = require("../helpers/questionImportParser");
const { aiConfig, parseQuestionsWithAi, AI_TIMEOUT_MS } = require("../helpers/aiQuestionParser");

/** Vercel дозволяє ~4,5 МБ тіла запиту — тримаємося того ж ліміту, що й завантаження зображень. */
const MAX_IMPORT_BYTES = 4 * 1024 * 1024;

/** Блок тесту визначається предметом: укр. мова й математика — блок 1, решта — блок 2. */
const BLOCK1_SUBJECTS = new Set(["ukr_language", "math"]);
const SUBJECTS = Object.keys(SUBJECT_SLUG_TO_DISPLAY);
const TYPES = [
  "single_choice",
  "multi_select",
  "open_numeric",
  "number",
  "matching",
  "sequence",
  "cloze_matching",
  "structured_open",
];
const BUILTIN_TITLES = { 1: "Вбудований бланк (день 1)", 2: "Вбудований бланк (день 2)" };

function blockForSubject(subject) {
  return BLOCK1_SUBJECTS.has(subject) ? 1 : 2;
}

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function str(v, max = 20000) {
  return typeof v === "string" ? v.slice(0, max) : v == null ? "" : String(v).slice(0, max);
}

function optStr(v, max = 20000) {
  const s = str(v, max).trim();
  return s === "" ? undefined : s;
}

/** [{ key, text, image?, html? }] — порожні рядки відкидаються. */
function cleanItems(list, max = 20) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.slice(0, max).forEach((raw) => {
    if (!raw || typeof raw !== "object") return;
    const key = str(raw.key, 12).trim();
    if (!key) return;
    const item = { key, text: str(raw.text, 5000) };
    const image = optStr(raw.image, 600);
    const html = optStr(raw.html, 20000);
    if (image) item.image = image;
    if (html) item.html = html;
    out.push(item);
  });
  return out;
}

function hasDuplicateKeys(items) {
  const keys = items.map((i) => i.key);
  return new Set(keys).size !== keys.length;
}

/**
 * Перевіряє та нормалізує тіло питання за типом. Повертає { error } або { fields } для запису в Mongo.
 * Формат correctAnswer — той самий, що перевіряє isAnswerCorrect у sessionController.
 */
function buildQuestionFields(body) {
  const type = str(body.type, 40).trim();
  if (!TYPES.includes(type)) return { error: "Невідомий тип питання" };

  const questionText = str(body.questionText).trim();
  const htmlText = optStr(body.htmlText);
  if (!questionText && !htmlText) return { error: "Введіть умову питання" };

  const fields = {
    type,
    // у схемі questionText обов'язковий; якщо умова лише в HTML — нерозривний пробіл, як у банку
    questionText: questionText || " ",
    htmlText,
    instructionHtml: optStr(body.instructionHtml),
    questionTextAfterImage: optStr(body.questionTextAfterImage),
    questionStemUseHtml: body.questionStemUseHtml === true ? true : undefined,
    imagePath: optStr(body.imagePath, 600) || null,
    images: Array.isArray(body.images)
      ? body.images.map((x) => str(x, 600).trim()).filter(Boolean).slice(0, 10)
      : undefined,
    unit: "",
    options: [],
    leftItems: null,
    rightItems: null,
    items: null,
    choices: undefined,
    textBody: undefined,
    subQuestions: undefined,
    matchLayout: undefined,
    correctAnswer: null,
    isActive: body.isActive !== false,
  };
  if (fields.images && fields.images.length === 0) fields.images = undefined;

  if (type === "single_choice" || type === "multi_select") {
    const options = cleanItems(body.options);
    if (options.length < 2) return { error: "Додайте щонайменше два варіанти відповіді" };
    if (hasDuplicateKeys(options)) return { error: "Позначки варіантів не повинні повторюватися" };
    if (options.some((o) => !o.text.trim() && !o.image && !o.html)) {
      return { error: "Заповніть текст кожного варіанта відповіді" };
    }
    const keys = new Set(options.map((o) => o.key));
    fields.options = options;
    if (type === "single_choice") {
      const correct = str(body.correctAnswer, 12).trim();
      if (!keys.has(correct)) return { error: "Позначте правильний варіант відповіді" };
      fields.correctAnswer = correct;
    } else {
      const raw = Array.isArray(body.correctAnswer) ? body.correctAnswer : [];
      const correct = [...new Set(raw.map((x) => str(x, 12).trim()))].filter((k) => keys.has(k)).sort();
      if (correct.length === 0) return { error: "Позначте щонайменше один правильний варіант" };
      fields.correctAnswer = correct;
    }
    return { fields };
  }

  if (type === "open_numeric" || type === "number") {
    const correct = str(body.correctAnswer, 200).trim();
    if (!correct) return { error: "Введіть правильну відповідь" };
    fields.correctAnswer = correct;
    fields.unit = str(body.unit, 40).trim();
    return { fields };
  }

  if (type === "matching") {
    const left = cleanItems(body.leftItems);
    const right = cleanItems(body.rightItems);
    if (left.length < 2 || right.length < 2) {
      return { error: "У відповідності має бути щонайменше два рядки та два варіанти" };
    }
    if (hasDuplicateKeys(left) || hasDuplicateKeys(right)) {
      return { error: "Позначки у відповідності не повинні повторюватися" };
    }
    const rightKeys = new Set(right.map((r) => r.key));
    const src = body.correctAnswer && typeof body.correctAnswer === "object" ? body.correctAnswer : {};
    const correct = {};
    for (const l of left) {
      const v = str(src[l.key], 12).trim();
      if (!rightKeys.has(v)) return { error: `Оберіть правильну пару для рядка «${l.key}»` };
      correct[l.key] = v;
    }
    fields.leftItems = left;
    fields.rightItems = right;
    fields.correctAnswer = correct;
    const layout = str(body.matchLayout, 10).trim();
    fields.matchLayout = layout === "grid" || layout === "drag" ? layout : undefined;
    return { fields };
  }

  if (type === "sequence") {
    const items = cleanItems(body.items);
    if (items.length < 2) return { error: "У послідовності має бути щонайменше два елементи" };
    if (hasDuplicateKeys(items)) return { error: "Позначки елементів не повинні повторюватися" };
    const keys = items.map((i) => i.key);
    const raw = Array.isArray(body.correctAnswer) ? body.correctAnswer.map((x) => str(x, 12).trim()) : [];
    const sameSet = raw.length === keys.length && new Set(raw).size === raw.length && raw.every((k) => keys.includes(k));
    if (!sameSet) return { error: "Вкажіть правильний порядок для всіх елементів" };
    fields.items = items;
    fields.correctAnswer = raw;
    return { fields };
  }

  if (type === "cloze_matching") {
    const choices = Array.isArray(body.choices) ? body.choices.slice(0, 30) : [];
    if (choices.length === 0) return { error: "Для тексту з пропусками потрібен список варіантів (choices)" };
    const ca = body.correctAnswer;
    if (!ca || typeof ca !== "object" || Array.isArray(ca) || Object.keys(ca).length === 0) {
      return { error: "Для тексту з пропусками потрібні правильні відповіді (номер пропуску → варіант)" };
    }
    fields.choices = choices;
    fields.textBody = optStr(body.textBody, 50000);
    fields.correctAnswer = ca;
    return { fields };
  }

  // structured_open
  const subs = Array.isArray(body.subQuestions)
    ? body.subQuestions
        .slice(0, 20)
        .map((s) => ({
          key: str(s && s.key, 12).trim(),
          question: str(s && s.question, 5000).trim(),
          correctAnswer: str(s && s.correctAnswer, 200).trim(),
        }))
        .filter((s) => s.key && s.question)
    : [];
  if (subs.length === 0) return { error: "Додайте щонайменше одне підпитання" };
  if (new Set(subs.map((s) => s.key)).size !== subs.length) {
    return { error: "Позначки підпитань не повинні повторюватися" };
  }
  const correct = {};
  for (const s of subs) {
    if (!s.correctAnswer) return { error: `Введіть відповідь для підпитання «${s.key}»` };
    correct[s.key] = s.correctAnswer;
  }
  fields.subQuestions = subs;
  fields.correctAnswer = correct;
  return { fields };
}

async function variantExists(number) {
  if (!isValidVariantNumber(number)) return false;
  if (isBuiltinVariant(number)) return true;
  return !!(await TestVariant.exists({ number }));
}

/** Редагувати можна лише варіанти, створені в адмінці. */
async function requireEditableVariant(res, raw) {
  const number = Number(raw);
  if (!isValidVariantNumber(number)) {
    fail(res, 400, "Некоректний номер варіанта");
    return null;
  }
  if (isBuiltinVariant(number)) {
    fail(res, 400, "Вбудовані варіанти 1 і 2 не редагуються. Створіть копію та змінюйте її.");
    return null;
  }
  if (!(await TestVariant.exists({ number }))) {
    fail(res, 404, "Варіант не знайдено");
    return null;
  }
  return number;
}

function newQuestionId(subject, variant) {
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${subject}_c${variant}_${Date.now().toString(36)}${rnd}`;
}

async function nextQuestionNumber(subject, variant) {
  const last = await Question.findOne({ subject, variant }).sort({ questionNumber: -1 }).select("questionNumber").lean();
  return last && Number.isFinite(last.questionNumber) ? last.questionNumber + 1 : 1;
}

function decodedHeader(req, name) {
  const raw = String((req.headers && req.headers[name]) || "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Не даємо ШІ-виклику з'їсти весь бюджет часу serverless-функції.
 * Якщо запит перевищив дедлайн — повертаємо fallback і йдемо до евристики.
 */
function withDeadline(promise, ms, fallback) {
  let timer;
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

/** Контекст імпорту: однопредметний варіант жорстко обмежує предмет своїм налаштуванням. */
async function importContext(variant) {
  const doc = await TestVariant.findOne({ number: variant })
    .select("singleSubjectMode singleSubject")
    .lean();
  return {
    singleSubjectMode: !!doc && !!doc.singleSubjectMode,
    subject: doc && doc.singleSubject ? String(doc.singleSubject) : "",
  };
}

/** GET /admin/test-builder/variants — усі варіанти з кількістю питань за предметами. */
exports.listVariants = async (_req, res) => {
  try {
    const [custom, counts, studentVariant] = await Promise.all([
      TestVariant.find().sort({ number: 1 }).lean(),
      Question.aggregate([
        { $match: { isActive: { $ne: false } } },
        { $group: { _id: { variant: { $ifNull: ["$variant", 1] }, subject: "$subject" }, n: { $sum: 1 } } },
      ]),
      getStudentVariant(),
    ]);
    const byVariant = new Map();
    counts.forEach((c) => {
      const v = Number(c._id.variant) || 1;
      if (!byVariant.has(v)) byVariant.set(v, {});
      byVariant.get(v)[c._id.subject] = c.n;
    });
    const row = (number, title, description, builtin, mode = {}, timerMinutes = DEFAULT_TIMER_MINUTES) => {
      const subjectCounts = byVariant.get(number) || {};
      const configuredTimer = Number(timerMinutes);
      const result = {
        number,
        title,
        description: description || "",
        builtin,
        counts: subjectCounts,
        total: Object.values(subjectCounts).reduce((a, b) => a + b, 0),
        isStudentVariant: number === studentVariant,
        singleSubjectMode: !!mode.singleSubjectMode,
        singleSubject: mode.singleSubject || "",
        singleSubjectName: mode.singleSubject ? subjectSlugToDisplay(mode.singleSubject) : "",
        timerMinutes:
          Number.isInteger(configuredTimer) && configuredTimer >= 1 && configuredTimer <= 360
            ? configuredTimer
            : DEFAULT_TIMER_MINUTES,
      };
      result.ready = isVariantReady(result);
      return result;
    };
    const variants = [
      ...BUILTIN_VARIANTS.map((n) => row(n, BUILTIN_TITLES[n] || "", "", true)),
      ...custom.map((v) => row(v.number, v.title || "", v.description, false, v, v.timerMinutes)),
    ];
    res.json({
      success: true,
      variants,
      studentVariant,
      subjects: SUBJECTS.map((slug) => ({ slug, name: SUBJECT_SLUG_TO_DISPLAY[slug], block: blockForSubject(slug) })),
    });
  } catch (err) {
    console.error("[testBuilder.listVariants]", err);
    fail(res, 500, "Помилка сервера");
  }
};

/** POST /admin/test-builder/variants — body: { title?, description?, copyFrom? } */
exports.createVariant = async (req, res) => {
  try {
    const body = req.body || {};
    const title = str(body.title, 120).trim();
    const description = str(body.description, 500).trim();
    const hasCopy = body.copyFrom !== undefined && body.copyFrom !== null && String(body.copyFrom) !== "";
    const copyFrom = hasCopy ? Number(body.copyFrom) : null;
    if (hasCopy && !(await variantExists(copyFrom))) return fail(res, 400, "Варіант для копіювання не знайдено");

    const mode = parseVariantMode(body, null);
    if (mode.error) return fail(res, 400, mode.error);
    const timer = parseTimerMinutes(body, null);
    if (timer.error) return fail(res, 400, timer.error);

    const last = await TestVariant.findOne().sort({ number: -1 }).select("number").lean();
    const number = Math.max(Math.max(...BUILTIN_VARIANTS), last ? last.number : 0) + 1;
    if (number > MAX_VARIANT_NUMBER) return fail(res, 400, "Досягнуто максимальної кількості варіантів");

    const variant = await TestVariant.create({
      number,
      title,
      description,
      singleSubjectMode: mode.singleSubjectMode,
      singleSubject: mode.singleSubject,
      timerMinutes: timer.timerMinutes,
    });

    let copied = 0;
    if (hasCopy) {
      const sourceFilter =
        copyFrom === 1
          ? { $or: [{ variant: 1 }, { variant: { $exists: false } }, { variant: null }] }
          : { variant: copyFrom };
      // В однопредметному режимі копіюємо лише обраний предмет — інші предмети не «притягуються».
      const filter = mode.singleSubjectMode
        ? { $and: [sourceFilter, { subject: mode.singleSubject }] }
        : sourceFilter;
      const src = await Question.find(filter).lean();
      if (src.length > 0) {
        const docs = src.map((q) => {
          const { _id, createdAt, updatedAt, ...rest } = q;
          return { ...rest, variant: number, source: { file: "admin-builder", variant: String(number) } };
        });
        try {
          // без валідації Mongoose: копіюємо документи як є (вони вже пройшли її під час імпорту)
          const result = await Question.collection.insertMany(docs, { ordered: false });
          copied = result.insertedCount || 0;
        } catch (e) {
          await Question.deleteMany({ variant: number });
          await TestVariant.deleteOne({ number });
          throw e;
        }
      }
    }
    res.json({
      success: true,
      variant: {
        number: variant.number,
        title,
        description,
        singleSubjectMode: mode.singleSubjectMode,
        singleSubject: mode.singleSubject,
        timerMinutes: timer.timerMinutes,
      },
      copied,
    });
  } catch (err) {
    console.error("[testBuilder.createVariant]", err);
    fail(res, 500, "Не вдалося створити варіант");
  }
};

/** PATCH /admin/test-builder/variants/:number — body: { title?, description? } */
exports.updateVariant = async (req, res) => {
  try {
    const number = await requireEditableVariant(res, req.params.number);
    if (number == null) return;
    const body = req.body || {};
    const current = await TestVariant.findOne({ number })
      .select("title description singleSubjectMode singleSubject timerMinutes")
      .lean();
    const mode = parseVariantMode(body, current);
    if (mode.error) return fail(res, 400, mode.error);
    const timer = parseTimerMinutes(body, current);
    if (timer.error) return fail(res, 400, timer.error);

    const set = {};
    if (body.title !== undefined) set.title = str(body.title, 120).trim();
    if (body.description !== undefined) set.description = str(body.description, 500).trim();
    set.singleSubjectMode = mode.singleSubjectMode;
    set.singleSubject = mode.singleSubject;
    set.timerMinutes = timer.timerMinutes;
    const doc = await TestVariant.findOneAndUpdate({ number }, { $set: set }, { new: true }).lean();
    res.json({
      success: true,
      variant: {
        number,
        title: doc.title,
        description: doc.description,
        singleSubjectMode: !!doc.singleSubjectMode,
        singleSubject: doc.singleSubject || "",
        timerMinutes: timer.timerMinutes,
      },
    });
  } catch (err) {
    console.error("[testBuilder.updateVariant]", err);
    fail(res, 500, "Не вдалося зберегти варіант");
  }
};

/** DELETE /admin/test-builder/variants/:number — видаляє варіант разом із його питаннями. */
exports.deleteVariant = async (req, res) => {
  try {
    const number = await requireEditableVariant(res, req.params.number);
    if (number == null) return;
    if ((await getStudentVariant()) === number) {
      return fail(res, 400, "Цей варіант зараз обрано для учнів. Спершу оберіть інший у «Доступ учнів».");
    }
    // уже розпочаті сесії зберігають власний знімок питань, тож їх це не зачіпає
    const del = await Question.deleteMany({ variant: number });
    await TestVariant.deleteOne({ number });
    res.json({ success: true, deletedQuestions: del.deletedCount || 0 });
  } catch (err) {
    console.error("[testBuilder.deleteVariant]", err);
    fail(res, 500, "Не вдалося видалити варіант");
  }
};

/** GET /admin/test-builder/questions?variant=&subject= */
exports.listQuestions = async (req, res) => {
  try {
    const variant = Number(req.query.variant);
    const subject = str(req.query.subject, 40).trim();
    if (!(await variantExists(variant))) return fail(res, 404, "Варіант не знайдено");
    if (!SUBJECTS.includes(subject)) return fail(res, 400, "Невідомий предмет");
    const filter =
      variant === 1
        ? { subject, $or: [{ variant: 1 }, { variant: { $exists: false } }, { variant: null }] }
        : { subject, variant };
    const questions = await Question.find(filter).sort({ questionNumber: 1, _id: 1 }).lean();
    res.json({ success: true, editable: !isBuiltinVariant(variant), questions });
  } catch (err) {
    console.error("[testBuilder.listQuestions]", err);
    fail(res, 500, "Помилка сервера");
  }
};

/** POST /admin/test-builder/questions — body: { variant, subject, ...поля питання } */
exports.createQuestion = async (req, res) => {
  try {
    const body = req.body || {};
    const variant = await requireEditableVariant(res, body.variant);
    if (variant == null) return;
    const subject = str(body.subject, 40).trim();
    if (!SUBJECTS.includes(subject)) return fail(res, 400, "Невідомий предмет");
    const built = buildQuestionFields(body);
    if (built.error) return fail(res, 400, built.error);

    const doc = new Question({
      ...built.fields,
      id: newQuestionId(subject, variant),
      subject,
      variant,
      block: blockForSubject(subject),
      questionNumber: await nextQuestionNumber(subject, variant),
      source: { file: "admin-builder", variant: String(variant) },
    });
    await doc.save();
    res.json({ success: true, question: doc.toObject() });
  } catch (err) {
    console.error("[testBuilder.createQuestion]", err);
    fail(res, err && err.name === "ValidationError" ? 400 : 500, (err && err.message) || "Не вдалося створити питання");
  }
};

/**
 * POST /admin/test-builder/import/parse — сирі байти DOCX/DOC/PDF у тілі запиту.
 * Повертає чорновики питань для прев'ю; у БД нічого не пише.
 */
exports.parseImportedDocument = async (req, res) => {
  try {
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) return fail(res, 400, "Файл не передано");
    const variant = await requireEditableVariant(res, req.headers["x-variant"] || req.query.variant);
    if (variant == null) return;

    const fileName = decodedHeader(req, "x-file-name") || "document";
    const variantContext = await importContext(variant);
    const requestedSubject = str(decodedHeader(req, "x-subject"), 40).trim();
    const context = {
      singleSubjectMode: variantContext.singleSubjectMode,
      subject: variantContext.singleSubjectMode
        ? variantContext.subject
        : requestedSubject || variantContext.subject,
    };

    const extracted = extractTextFromFile(buf, fileName);
    if (!extracted.text || extracted.text.trim().length < 10) {
      return fail(res, 400, extracted.warning || "Не вдалося витягти текст із файлу");
    }

    const warnings = [];
    if (extracted.warning) warnings.push(extracted.warning);

    const ai = aiConfig();
    const useAi = String(req.headers["x-use-ai"] == null ? "true" : req.headers["x-use-ai"]).toLowerCase() !== "false";
    let engine = "heuristic";
    let questions = [];
    if (ai.available && !useAi) {
      warnings.push("ШІ вимкнено для цього запиту — використано евристичний розбір.");
    } else if (ai.available) {
      const result = await withDeadline(parseQuestionsWithAi(extracted.text, context), AI_TIMEOUT_MS + 2_000, {
        questions: [],
        warnings: [],
        error: "час очікування ШІ вичерпано",
      });
      if (result.error) warnings.push(`ШІ недоступний: ${result.error}. Використано евристичний розбір.`);
      if (result.warnings && result.warnings.length) warnings.push(...result.warnings);
      if (result.questions && result.questions.length) {
        questions = result.questions;
        engine = "groq";
      }
    } else {
      warnings.push("GROQ_API_KEY не задано — використано евристичний розбір. Текст можна відредагувати в прев'ю.");
    }

    if (questions.length === 0) {
      const fallback = parseQuestionsFromText(extracted.text, context);
      questions = fallback.questions;
      if (fallback.warnings && fallback.warnings.length) warnings.push(...fallback.warnings);
    }

    questions.forEach((q, i) => {
      if (variantContext.singleSubjectMode) q.subject = variantContext.subject;
      if (!q.sourceNumber) q.sourceNumber = i + 1;
    });

    return res.json({
      success: true,
      engine,
      aiAvailable: ai.available,
      aiModel: ai.available ? ai.model : null,
      fileName,
      textChars: extracted.text.length,
      extractMethod: extracted.method || null,
      questions,
      warnings: [...new Set(warnings)],
    });
  } catch (err) {
    console.error("[testBuilder.parseImportedDocument]", err);
    return fail(res, 500, (err && err.message) || "Не вдалося розібрати файл");
  }
};

/**
 * POST /admin/test-builder/import/questions — пакетний імпорт відредагованого прев'ю.
 * Body: { variant, defaultSubject, fileName, questions: [...] }.
 */
exports.importQuestions = async (req, res) => {
  try {
    const body = req.body || {};
    const variant = await requireEditableVariant(res, body.variant);
    if (variant == null) return;

    const list = Array.isArray(body.questions) ? body.questions : [];
    if (list.length === 0) return fail(res, 400, "Немає питань для імпорту");
    if (list.length > 100) return fail(res, 400, "За один раз можна імпортувати не більше 100 питань");

    const variantContext = await importContext(variant);
    const context = {
      singleSubjectMode: variantContext.singleSubjectMode,
      subject: variantContext.singleSubjectMode
        ? variantContext.subject
        : str(body.defaultSubject, 40).trim() || variantContext.subject,
    };
    if (!context.subject) return fail(res, 400, "Вкажіть предмет для імпортованих питань");

    const prepared = [];
    for (let i = 0; i < list.length; i++) {
      const draft = normalizeImportedQuestion(list[i], context);
      const built = buildQuestionFields(draft);
      if (built.error) {
        return fail(res, 400, `Питання ${draft.sourceNumber || i + 1}: ${built.error}`);
      }
      prepared.push({ fields: built.fields, subject: draft.subject, sourceNumber: draft.sourceNumber || i + 1 });
    }

    const nextBySubject = new Map();
    for (const item of prepared) {
      if (!nextBySubject.has(item.subject)) {
        nextBySubject.set(item.subject, await nextQuestionNumber(item.subject, variant));
      }
    }

    const fileName = str(body.fileName, 200).trim() || "admin-import";
    const docs = prepared.map((item) => {
      const number = nextBySubject.get(item.subject);
      nextBySubject.set(item.subject, number + 1);
      return {
        ...item.fields,
        id: newQuestionId(item.subject, variant),
        subject: item.subject,
        variant,
        block: blockForSubject(item.subject),
        questionNumber: number,
        source: { file: `admin-import: ${fileName}`, variant: String(variant) },
      };
    });

    const createdIds = [];
    try {
      for (const doc of docs) {
        const created = new Question(doc);
        await created.save();
        createdIds.push(created._id);
      }
    } catch (err) {
      if (createdIds.length) await Question.deleteMany({ _id: { $in: createdIds } });
      throw err;
    }

    return res.json({ success: true, imported: docs.length, fileName });
  } catch (err) {
    console.error("[testBuilder.importQuestions]", err);
    return fail(res, err && err.name === "ValidationError" ? 400 : 500, (err && err.message) || "Не вдалося імпортувати питання");
  }
};

/** PUT /admin/test-builder/questions/:id — :id це _id документа */
exports.updateQuestion = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return fail(res, 400, "Некоректний id");
    const doc = await Question.findById(id);
    if (!doc) return fail(res, 404, "Питання не знайдено");
    if ((await requireEditableVariant(res, doc.variant)) == null) return;
    const built = buildQuestionFields(req.body || {});
    if (built.error) return fail(res, 400, built.error);
    Object.entries(built.fields).forEach(([k, v]) => doc.set(k, v));
    await doc.save();
    res.json({ success: true, question: doc.toObject() });
  } catch (err) {
    console.error("[testBuilder.updateQuestion]", err);
    fail(res, err && err.name === "ValidationError" ? 400 : 500, (err && err.message) || "Не вдалося зберегти питання");
  }
};

/** DELETE /admin/test-builder/questions/:id — після видалення нумерація предмета ущільнюється. */
exports.deleteQuestion = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return fail(res, 400, "Некоректний id");
    const doc = await Question.findById(id).select("variant subject").lean();
    if (!doc) return fail(res, 404, "Питання не знайдено");
    if ((await requireEditableVariant(res, doc.variant)) == null) return;
    await Question.deleteOne({ _id: id });
    await renumber(doc.subject, doc.variant);
    res.json({ success: true });
  } catch (err) {
    console.error("[testBuilder.deleteQuestion]", err);
    fail(res, 500, "Не вдалося видалити питання");
  }
};

/** POST /admin/test-builder/questions/:id/duplicate — копія питання в кінець того самого предмета. */
exports.duplicateQuestion = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return fail(res, 400, "Некоректний id");
    const src = await Question.findById(id).lean();
    if (!src) return fail(res, 404, "Питання не знайдено");
    if ((await requireEditableVariant(res, src.variant)) == null) return;
    const { _id, createdAt, updatedAt, ...rest } = src;
    const doc = {
      ...rest,
      id: newQuestionId(src.subject, src.variant),
      questionNumber: await nextQuestionNumber(src.subject, src.variant),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const result = await Question.collection.insertOne(doc);
    res.json({ success: true, question: { ...doc, _id: result.insertedId } });
  } catch (err) {
    console.error("[testBuilder.duplicateQuestion]", err);
    fail(res, 500, "Не вдалося скопіювати питання");
  }
};

async function renumber(subject, variant, orderedIds) {
  const docs = await Question.find({ subject, variant }).sort({ questionNumber: 1, _id: 1 }).select("_id").lean();
  let ids = docs.map((d) => String(d._id));
  if (Array.isArray(orderedIds)) {
    const known = new Set(ids);
    const wanted = orderedIds.map(String).filter((x) => known.has(x));
    const wantedSet = new Set(wanted);
    ids = [...wanted, ...ids.filter((x) => !wantedSet.has(x))];
  }
  if (ids.length === 0) return;
  await Question.bulkWrite(
    ids.map((qid, i) => ({
      updateOne: { filter: { _id: new mongoose.Types.ObjectId(qid) }, update: { $set: { questionNumber: i + 1 } } },
    }))
  );
}

/** POST /admin/test-builder/questions/reorder — body: { variant, subject, ids: [_id, ...] } */
exports.reorderQuestions = async (req, res) => {
  try {
    const body = req.body || {};
    const variant = await requireEditableVariant(res, body.variant);
    if (variant == null) return;
    const subject = str(body.subject, 40).trim();
    if (!SUBJECTS.includes(subject)) return fail(res, 400, "Невідомий предмет");
    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => mongoose.isValidObjectId(String(x))) : [];
    await renumber(subject, variant, ids);
    res.json({ success: true });
  } catch (err) {
    console.error("[testBuilder.reorderQuestions]", err);
    fail(res, 500, "Не вдалося змінити порядок");
  }
};

exports.MAX_IMPORT_BYTES = MAX_IMPORT_BYTES;
