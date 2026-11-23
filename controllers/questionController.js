const mongoose = require("mongoose");
const Session = require("../models/Session");
const Question = require("../models/Question");
const { normalizeQuestion } = require("../helpers/normalizeQuestion");
const { normalizeVariantNumber } = require("../helpers/variants");
const {
  loadMergedQuestionBank,
  clearMergedQuestionBankCache,
} = require("../helpers/questionBankLoader");
const {
  loadVariant2QuestionBankById,
  clearVariant2QuestionBankCache,
} = require("../helpers/variant2BankLoader");

function safeNormalize(doc, label) {
  try {
    return normalizeQuestion(doc);
  } catch (e) {
    console.error(`[getQuestions] normalizeQuestion ${label}`, e);
    return null;
  }
}

function normalizeSessionVariant(v) {
  return normalizeVariantNumber(v);
}

/** Правильні відповіді лишаються на сервері — перевірка й підрахунок балів відбуваються тут. */
function stripAnswerKeys(list) {
  return list.map((q) => {
    if (!q || typeof q !== "object") return q;
    const { correct, correctAnswer, correctAnswers, answerKey, ...rest } = q;
    return rest;
  });
}

/** Знімок однопредметної сесії вже зберігається в клієнтському форматі (normalizeQuestion). */
function snapshotForResponse(session) {
  const list = Array.isArray(session && session.questions) ? session.questions : [];
  return list.filter((q) => q && typeof q === "object");
}

/**
 * Варіант бланка з документа сесії; якщо поле variant у сесії відсутнє/за замовчуванням 1,
 * але знімок питань зібраний з Mongo для variant 2 — підставляємо 2 (інакше JSON variant 2 не застосовується).
 */
function resolveSessionVariant(session) {
  const fromDoc = normalizeSessionVariant(session && session.variant);
  if (fromDoc !== 1) return fromDoc;
  const qs = session && Array.isArray(session.questions) ? session.questions : [];
  const snapshotSaysV2 = qs.some(
    (q) => q && typeof q === "object" && Number(q.variant) === 2
  );
  if (snapshotSaysV2) return 2;
  return fromDoc;
}

/**
 * Варіант для злиття з банком: якщо клієнт передав clientVariant (з логіну), він має пріоритет над полем session.variant.
 * Інакше стара сесія з variant:1 показувала б контент варіанту 1, навіть після входу з «Варіант 2».
 */
function pickDisplayVariant(session, clientVariantQuery) {
  // Власні варіанти (3+) ніколи не зливаються з JSON-банками бланків 1/2 — клієнтський
  // variant не має права перемкнути таку сесію на інший варіант.
  const sessionVariant = resolveSessionVariant(session);
  if (sessionVariant > 2) return sessionVariant;

  const hasClient =
    clientVariantQuery !== undefined &&
    clientVariantQuery !== null &&
    String(clientVariantQuery).trim() !== "";
  if (hasClient) {
    const v = normalizeSessionVariant(clientVariantQuery);
    const fromSession = sessionVariant;
    if (v !== fromSession) {
      console.log(
        "[getQuestions] clientVariant=",
        v,
        "overrides resolved session variant",
        fromSession,
        "(session.variant=",
        session && session.variant,
        ")"
      );
    }
    return v;
  }
  return resolveSessionVariant(session);
}

/**
 * У Mongo/сесії id часто `ukr_language_v2_N`, у `data/question_bank_variant2/ukr_language_variant_2.json` — `ukr_language_N`
 * (як `english_v2_*` у своєму JSON). Без цього `byIdBankV2.get(id)` дає undefined і merge не бачить htmlText / options[].html.
 */
function variant2UkrBankLookupId(sessionQuestionId) {
  const s = String(sessionQuestionId || "");
  const m = /^ukr_language_v2_(\d+)$/i.exec(s);
  if (m) return `ukr_language_${m[1]}`;
  return s;
}

function variant2MathBankLookupId(sessionQuestionId) {
  const s = String(sessionQuestionId || "");
  const m = /^math_v2_(\d+)$/i.exec(s);
  if (m) return `math_${m[1]}`;
  return s;
}

function variant2BankLookupId(sessionQuestionId) {
  const afterUkr = variant2UkrBankLookupId(sessionQuestionId);
  return variant2MathBankLookupId(afterUkr);
}

/** Після normalize з банку id лишається як у JSON (`ukr_language_1`); для UI потрібен id зі знімка сесії (`ukr_language_v2_1`). */
function applySessionQuestionId(normalized, sessionQuestionId) {
  if (!normalized || sessionQuestionId == null) return normalized;
  const want = String(sessionQuestionId);
  if (String(normalized.id) !== want) {
    return { ...normalized, id: want };
  }
  return normalized;
}

function isBlank(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function mergeOptionArrays(mongoOptions, bankOptions) {
  if (!Array.isArray(mongoOptions) || !Array.isArray(bankOptions)) {
    return Array.isArray(mongoOptions) ? mongoOptions : bankOptions;
  }
  const max = Math.max(mongoOptions.length, bankOptions.length);
  const merged = [];
  for (let i = 0; i < max; i++) {
    const m = mongoOptions[i];
    const b = bankOptions[i];
    if (m == null && b != null) {
      merged.push(b);
      continue;
    }
    if (m != null && b == null) {
      merged.push(m);
      continue;
    }
    if (m == null && b == null) {
      merged.push(m);
      continue;
    }
    if (typeof m !== "object" || typeof b !== "object") {
      merged.push(m ?? b);
      continue;
    }
    const out = { ...m };
    ["html", "image", "text", "key"].forEach((k) => {
      if (isBlank(out[k]) && !isBlank(b[k])) {
        out[k] = b[k];
      }
    });
    merged.push(out);
  }
  return merged;
}

function mergeMatchItems(mongoItems, bankItems) {
  if (!Array.isArray(mongoItems) || !Array.isArray(bankItems)) {
    return Array.isArray(mongoItems) ? mongoItems : bankItems;
  }
  const max = Math.max(mongoItems.length, bankItems.length);
  const merged = [];
  for (let i = 0; i < max; i++) {
    const m = mongoItems[i];
    const b = bankItems[i];
    if (m == null && b != null) {
      merged.push(b);
      continue;
    }
    if (m != null && b == null) {
      merged.push(m);
      continue;
    }
    if (m == null && b == null) {
      merged.push(m);
      continue;
    }
    if (typeof m !== "object" || typeof b !== "object") {
      merged.push(m ?? b);
      continue;
    }
    const out = { ...m };
    ["html", "text", "key"].forEach((k) => {
      if (isBlank(out[k]) && !isBlank(b[k])) {
        out[k] = b[k];
      }
    });
    merged.push(out);
  }
  return merged;
}

/**
 * Після звичайного merge: якщо в банку variant 2 задано html варіанта — завжди брати з банку
 * (Mongo міг зберегти застарілий html до правок у JSON).
 */
function mergeOptionArraysWithBankHtmlWinning(mongoOptions, bankOptions) {
  const merged = mergeOptionArrays(mongoOptions, bankOptions);
  if (!Array.isArray(bankOptions)) return merged;
  return merged.map((opt, i) => {
    const b = bankOptions[i];
    if (b && typeof b.html === "string" && b.html.trim() !== "") {
      const base = opt && typeof opt === "object" ? { ...opt } : {};
      return { ...base, html: b.html.trim() };
    }
    return opt;
  });
}

/**
 * @param {{ bankHtmlFirst?: boolean; preferBankMedia?: boolean }} mergeOpts
 * bankHtmlFirst: лише для сесії variant 2 + укр. мова — htmlText і option.html з JSON-банку
 * мають перевагу над MongoDB (інші предмети / variant 1 не змінюються).
 * preferBankMedia: variant 2 — imagePath/images з JSON-банку переважають над копією в Mongo
 * (після імпорту/міграції в Mongo часто порожні або застарілі шляхи до рисунків);
 * для math також questionText з банку (оновлення тексту без повторного імпорту в Mongo).
 */
function mergeMongoWithBankQuestion(mongoDoc, bankDoc, mergeOpts) {
  if (!mongoDoc) return bankDoc || null;
  if (!bankDoc) return mongoDoc;

  /** Біологія: текст з JSON-банку — джерело правди; imagePath/images не затираємо null-ом з банку (інакше зникають рисунки після імпорту в Mongo). */
  if (String(bankDoc.subject || "") === "biology") {
    const merged = { ...mongoDoc };
    [
      "questionText",
      "questionStemUseHtml",
      "htmlText",
      "instructionHtml",
      "correctAnswer",
      "matchLayout",
      "type",
    ].forEach((f) => {
      if (Object.prototype.hasOwnProperty.call(bankDoc, f)) merged[f] = bankDoc[f];
    });
    if (Object.prototype.hasOwnProperty.call(bankDoc, "imagePath")) {
      merged.imagePath = !isBlank(bankDoc.imagePath) ? bankDoc.imagePath : merged.imagePath;
    }
    if (Object.prototype.hasOwnProperty.call(bankDoc, "questionTextAfterImage")) {
      if (isBlank(bankDoc.questionTextAfterImage)) {
        delete merged.questionTextAfterImage;
      } else {
        merged.questionTextAfterImage = bankDoc.questionTextAfterImage;
      }
    } else {
      delete merged.questionTextAfterImage;
    }
    if (Object.prototype.hasOwnProperty.call(bankDoc, "images")) {
      if (Array.isArray(bankDoc.images) && bankDoc.images.length > 0) {
        merged.images = [...bankDoc.images];
      } else if (Array.isArray(merged.images) && merged.images.length > 0) {
        merged.images = [...merged.images];
      } else {
        merged.images = undefined;
      }
    }
    if (Array.isArray(bankDoc.options)) {
      merged.options = JSON.parse(JSON.stringify(bankDoc.options));
    }
    if (Array.isArray(bankDoc.leftItems)) {
      merged.leftItems = JSON.parse(JSON.stringify(bankDoc.leftItems));
    }
    if (Array.isArray(bankDoc.rightItems)) {
      merged.rightItems = JSON.parse(JSON.stringify(bankDoc.rightItems));
    }
    if (Array.isArray(bankDoc.items)) {
      merged.items = JSON.parse(JSON.stringify(bankDoc.items));
    }
    return merged;
  }

  const merged = { ...mongoDoc };
  const preferBankMedia = mergeOpts && mergeOpts.preferBankMedia === true && bankDoc;
  if (preferBankMedia) {
    if (Object.prototype.hasOwnProperty.call(bankDoc, "imagePath")) {
      merged.imagePath = !isBlank(bankDoc.imagePath) ? bankDoc.imagePath : merged.imagePath;
    }
    if (Object.prototype.hasOwnProperty.call(bankDoc, "images")) {
      if (Array.isArray(bankDoc.images) && bankDoc.images.length > 0) {
        merged.images = [...bankDoc.images];
      }
    }
    if (String(bankDoc.subject || "") === "math" && !isBlank(bankDoc.questionText)) {
      merged.questionText = bankDoc.questionText;
    }
  }
  const bankHtmlFirst =
    mergeOpts &&
    mergeOpts.bankHtmlFirst === true &&
    String(bankDoc.subject || "") === "ukr_language";

  if (bankHtmlFirst) {
    if (!isBlank(bankDoc.htmlText)) {
      merged.htmlText = String(bankDoc.htmlText).trim();
    }
    if (!isBlank(bankDoc.instructionHtml)) {
      merged.instructionHtml = String(bankDoc.instructionHtml).trim();
    }
  }

  [
    "htmlText",
    "instructionHtml",
    "questionTextAfterImage",
    "questionStemUseHtml",
    "literatureIntroHtml",
    "literaturePassageHtml",
    "matchLayout",
  ].forEach((key) => {
    if (isBlank(merged[key]) && !isBlank(bankDoc[key])) {
      merged[key] = bankDoc[key];
    }
  });
  if (isBlank(merged.imagePath) && !isBlank(bankDoc.imagePath)) {
    merged.imagePath = bankDoc.imagePath;
  }
  if ((!Array.isArray(merged.images) || merged.images.length === 0) && Array.isArray(bankDoc.images) && bankDoc.images.length > 0) {
    merged.images = bankDoc.images;
  }
  if (Array.isArray(bankDoc.options)) {
    merged.options = bankHtmlFirst
      ? mergeOptionArraysWithBankHtmlWinning(merged.options, bankDoc.options)
      : mergeOptionArrays(merged.options, bankDoc.options);
  }
  if (Array.isArray(bankDoc.leftItems)) {
    merged.leftItems = mergeMatchItems(merged.leftItems, bankDoc.leftItems);
  }
  if (Array.isArray(bankDoc.rightItems)) {
    merged.rightItems = mergeMatchItems(merged.rightItems, bankDoc.rightItems);
  }
  if (isBlank(merged.textBody) && !isBlank(bankDoc.textBody)) {
    merged.textBody = bankDoc.textBody;
  }
  return merged;
}

/**
 * Task 4 у банку зібраний у english_task4 (текст + A–H). У сесії часто лише картки 17–22 без textBody/options —
 * підставляємо з нормалізованого english_task4.
 */
function patchEnglishTask4FromBank(merged, byIdBank, sessionVariant) {
  if (sessionVariant !== 1) return;
  const t4Raw = byIdBank.get("english_task4");
  if (!t4Raw) return;
  const t4Norm = safeNormalize(t4Raw, "bank:english_task4");
  if (!t4Norm) return;

  merged.forEach((q) => {
    if (!q) return;
    const subj = String(q.subject || "");
    const isEn = subj.includes("нглійськ") || subj.toLowerCase() === "english";
    if (!isEn) return;
    const n = Number(q.questionNumber);
    if (!Number.isFinite(n) || n < 17 || n > 22) return;

    if (isBlank(q.textBody) && !isBlank(t4Norm.textBody)) {
      q.textBody = String(t4Norm.textBody).trim();
    }

    const optEmpty =
      !Array.isArray(q.options) ||
      q.options.length === 0 ||
      q.options.every((t) => !String(t || "").trim());
    if (
      optEmpty &&
      Array.isArray(t4Norm.choiceLabels) &&
      t4Norm.choiceLabels.length > 0
    ) {
      q.choiceLabels = t4Norm.choiceLabels.map((e) => ({
        key: e.key != null ? String(e.key).trim() : "",
        text: e.text != null ? String(e.text) : "",
      }));
      q.choices = Array.isArray(t4Norm.choices)
        ? [...t4Norm.choices]
        : q.choiceLabels.map((e) => e.key);
    }
  });
}

/**
 * Питання для сесії: спочатку з MongoDB, якщо немає — з об’єднаного банку JSON (data/question_bank),
 * інакше зі знімка сесії. Так гарантуються актуальні htmlText/optionHtml після правок у файлах
 * навіть без імпорту або при іншій базі.
 */
exports.getQuestions = async (req, res) => {
  try {
    const sessionId = req.query.sessionId;
    if (!sessionId || !mongoose.isValidObjectId(String(sessionId))) {
      return res.status(400).json({
        success: false,
        message: "Не передано sessionId для отримання питань.",
      });
    }

    const session = await Session.findById(sessionId)
      .select("questions variant singleSubjectMode singleSubject")
      .lean();

    if (!session) {
      return res.status(404).json({
        success: false,
        message: "Сесію не знайдено.",
      });
    }

    // Однопредметний варіант: жодних підстановок variant з клієнта/знімка й жодного злиття з
    // JSON-банками інших бланків. Віддаємо тільки знімок цього ж варіанта.
    if (session.singleSubjectMode) {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate");
      return res.json(stripAnswerKeys(snapshotForResponse(session)));
    }

    const sessionVariant = pickDisplayVariant(session, req.query.clientVariant);
    const snapshot = Array.isArray(session.questions) ? session.questions : [];
    if (snapshot.length === 0) {
      return res.json([]);
    }

    const ids = snapshot
      .map((q) => {
        if (!q || typeof q !== "object") return "";
        if (q.id != null) return String(q.id);
        return "";
      })
      .filter(Boolean);

    const uniqueIds = [...new Set(ids)];

    let byIdMongo = new Map();
    if (uniqueIds.length > 0) {
      const filter =
        sessionVariant !== 1
          ? { id: { $in: uniqueIds }, variant: sessionVariant }
          : {
              id: { $in: uniqueIds },
              $or: [{ variant: 1 }, { variant: { $exists: false } }, { variant: null }],
            };
      console.log("[getQuestions] SESSION VARIANT:", sessionVariant, typeof sessionVariant);
      console.log("[getQuestions] MONGO FILTER:", JSON.stringify(filter));
      const docs = await Question.find(filter)
        .lean()
        .exec();
      byIdMongo = new Map(docs.map((d) => [String(d.id), d]));
    }

    const isCustomVariant = sessionVariant > 2;
    // Власні варіанти (3+) не зливаються з JSON-банками — навіть не завантажуємо їх,
    // щоб питання з інших бланків не могли потрапити у відповідь.
    let byIdBank = new Map();
    if (!isCustomVariant) {
      clearMergedQuestionBankCache();
      const { questions: bankList } = loadMergedQuestionBank();
      byIdBank = new Map(bankList.map((q) => [String(q.id), q]));
    }
    let byIdBankV2 = new Map();
    if (sessionVariant === 2) {
      clearVariant2QuestionBankCache();
      byIdBankV2 = loadVariant2QuestionBankById({ forceReload: true });
    }
    const out = ids.map((id) => {
      const bankAlias = sessionVariant === 2 ? variant2BankLookupId(id) : id;
      const bankQ =
        sessionVariant === 2
          ? byIdBankV2.get(id) ||
            byIdBankV2.get(bankAlias) ||
            byIdBank.get(id) ||
            byIdBank.get(bankAlias)
          : isCustomVariant
            ? undefined // варіанти з адмінки не зливаються з JSON-банками бланків 1 і 2
            : byIdBank.get(id);
      const mongoDoc = byIdMongo.get(id);
      /** Укр. мова: html у варіантах відповідей і htmlText з JSON-банку завжди актуальніші за копію в Mongo. */
      const bankHtmlFirst = bankQ && String(bankQ.subject || "") === "ukr_language";
      const preferBankMedia = sessionVariant === 2 && Boolean(bankQ);
      if (mongoDoc) {
        const normalizedSource = mergeMongoWithBankQuestion(mongoDoc, bankQ, {
          bankHtmlFirst,
          preferBankMedia,
        });
        const n = safeNormalize(normalizedSource, id);
        if (n) return applySessionQuestionId(n, id);
      }
      // Для variant 2 fallback лише з question_bank_variant2 (не з variant 1 bank).
      if (sessionVariant === 2) {
        if (bankQ) {
          const n = safeNormalize(bankQ, `v2bank:${id}`);
          if (n) return applySessionQuestionId(n, id);
        }
        return null;
      }
      if (bankQ) {
        const n = safeNormalize(bankQ, `bank:${id}`);
        if (n) return applySessionQuestionId(n, id);
      }
      const fallback = snapshot.find((s) => s && String(s.id) === id);
      return fallback != null ? applySessionQuestionId(fallback, id) : null;
    });

    const merged = out.filter((q) => q != null);

    patchEnglishTask4FromBank(merged, byIdBank, sessionVariant);

    const ukrForLog = merged.filter(
      (q) => q && (String(q.subject || "").includes("Українська") || String(q.id || "").startsWith("ukr_language"))
    );
    console.log("[getQuestions] sessionId=", String(sessionId), "total=", merged.length);
    console.log(
      "[getQuestions] UKR DEBUG (перші до 10 за порядком сесії):",
      ukrForLog.slice(0, 10).map((q) => ({
        id: q.id,
        type: q.type,
        questionFormat: q.questionFormat,
        hasOptionHtml: !!(q.optionHtml && q.optionHtml.some((h) => h != null && String(h).trim() !== "")),
        matchLayout: q.matchLayout,
        image: q.image,
        images: q.images,
        questionLen: typeof q.question === "string" ? q.question.length : 0,
      }))
    );
    const pickUkr = (num) => merged.find((q) => String(q.id) === `ukr_language_${num}`);
    [1, 2, 7, 14, 21, 22, 23, 24, 25, 26, 30].forEach((n) => {
      const q = pickUkr(n);
      if (q) {
        console.log(`[getQuestions] UKR #${n}`, {
          id: q.id,
          type: q.type,
          questionFormat: q.questionFormat,
          optionHtml: q.optionHtml,
          matchLayout: q.matchLayout,
          image: q.image,
          images: q.images,
          questionSlice: typeof q.question === "string" ? q.question.slice(0, 120) : "",
        });
      }
    });

    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    // правильні відповіді лишаються на сервері — перевірка й підрахунок балів відбуваються тут
    return res.json(stripAnswerKeys(merged));
  } catch (err) {
    console.error("[getQuestions]", err);
    return res.status(500).json({
      success: false,
      message: "Помилка сервера",
    });
  }
};
