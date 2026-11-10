/**
 * Maps a MongoDB Question document (lean) to the shape expected by the existing frontend test UI.
 */

const { subjectSlugToDisplay } = require("./subjectSlugs");

function displaySubject(subject) {
  if (typeof subject !== "string") return subject;
  return subjectSlugToDisplay(subject);
}

function typeForFrontend(mongoType) {
  if (mongoType === "single_choice") return "single";
  if (mongoType === "matching") return "match";
  if (mongoType === "number" || mongoType === "open_numeric") return "open";
  if (mongoType === "structured_open") return "structured_open";
  if (mongoType === "cloze_matching") return "cloze_matching";
  return mongoType;
}

function questionTextForClient(q) {
  const t = q.questionText;
  if (t === "\u00a0" || (typeof t === "string" && t.trim() === "")) {
    return "";
  }
  return typeof t === "string" ? t : "";
}

function attachLiteratureFields(out, q) {
  if (typeof q.literatureIntroHtml === "string" && q.literatureIntroHtml.trim() !== "") {
    out.literatureIntroHtml = q.literatureIntroHtml.trim();
  }
  if (typeof q.literaturePassageHtml === "string" && q.literaturePassageHtml.trim() !== "") {
    out.literaturePassageHtml = q.literaturePassageHtml.trim();
  }
}

/** Головне зображення стема: Mongo (`imagePath`) або вже нормалізований клієнтський об'єкт (`image`). */
function stemPrimaryImage(q) {
  if (!q || typeof q !== "object") return null;
  if (q.imagePath != null && String(q.imagePath).trim() !== "") return String(q.imagePath).trim();
  if (q.image != null && String(q.image).trim() !== "") return String(q.image).trim();
  return null;
}

function normalizeQuestion(q) {
  const base = {
    id: q.id,
    subject: displaySubject(q.subject),
    type: typeForFrontend(q.type),
    question: questionTextForClient(q),
    block: q.block,
    correct: q.correctAnswer,
    image: stemPrimaryImage(q),
  };
  if (typeof q.questionNumber === "number" && Number.isFinite(q.questionNumber)) {
    base.questionNumber = q.questionNumber;
  }
  if (Number.isInteger(q.variant) && q.variant >= 1) {
    base.variant = q.variant;
  }
  if (typeof q.task === "number" && Number.isFinite(q.task)) {
    base.task = q.task;
  }
  if (typeof q.taskGroup === "string" && q.taskGroup.trim()) {
    base.taskGroup = q.taskGroup.trim();
  }
  if (typeof q.groupKey === "string" && q.groupKey.trim()) {
    base.groupKey = q.groupKey.trim();
  }
  if (q.inputStyle === "dropdown" || q.inputStyle === "radio") {
    base.inputStyle = q.inputStyle;
  }
  if (q.choicePresentation === "letters_compact") {
    base.choicePresentation = q.choicePresentation;
  }

  if (q.type === "open_numeric" || q.type === "number") {
    const u = q.unit != null && String(q.unit).trim() !== "" ? String(q.unit).trim() : "";
    const useHtmlStem = typeof q.htmlText === "string" && q.htmlText.trim() !== "";
    const stem = useHtmlStem ? q.htmlText.trim() : questionTextForClient(q);
    const out = {
      ...base,
      type: "open",
      question: stem,
      unit: u,
      options: [],
      left: [],
      right: [],
    };
    if (useHtmlStem) {
      out.questionFormat = "html";
    }
    if (q.questionStemUseHtml === true) {
      out.questionStemUseHtml = true;
    }
    if (typeof q.instructionHtml === "string" && q.instructionHtml.trim() !== "") {
      out.instructionHtml = q.instructionHtml.trim();
    }
    if (Array.isArray(q.images) && q.images.length > 0) {
      out.images = [...q.images];
    }
    return out;
  }

  if (q.type === "structured_open") {
    const subs = Array.isArray(q.subQuestions) ? q.subQuestions : [];
    return {
      ...base,
      type: "structured_open",
      subQuestions: subs.map((s) => ({
        key: s && typeof s.key === "string" ? s.key.trim() : "",
        question: s && typeof s.question === "string" ? s.question : "",
      })),
      options: [],
      left: [],
      right: [],
    };
  }

  if (q.type === "matching") {
    const leftItems = Array.isArray(q.leftItems) ? q.leftItems : [];
    const left = leftItems.map((i) => {
      const t = i && typeof i.text === "string" ? i.text.trim() : "";
      const k = i && typeof i.key === "string" ? i.key.trim() : "";
      return t !== "" ? i.text : k || "";
    });
    const leftKeys = leftItems.map((i) => (i && typeof i.key === "string" ? i.key.trim() : ""));
    const right = Array.isArray(q.rightItems) ? q.rightItems.map((i) => i.text) : [];
    const rightKeys = Array.isArray(q.rightItems)
      ? q.rightItems.map((i) => (i && i.key ? String(i.key).trim() : ""))
      : [];
    const leftHtml = leftItems.map((i) =>
      i && typeof i.html === "string" && i.html.trim() !== "" ? i.html.trim() : null
    );
    const rightHtml = Array.isArray(q.rightItems)
      ? q.rightItems.map((i) =>
          i && typeof i.html === "string" && i.html.trim() !== "" ? i.html.trim() : null
        )
      : [];
    const useHtmlStem = typeof q.htmlText === "string" && q.htmlText.trim() !== "";
    const stem = useHtmlStem ? q.htmlText.trim() : questionTextForClient(q);
    const out = {
      ...base,
      question: stem,
      options: [],
      left,
      right,
    };
    if (typeof q.instructionHtml === "string" && q.instructionHtml.trim() !== "") {
      out.instructionHtml = q.instructionHtml.trim();
    }
    if (useHtmlStem) {
      out.questionFormat = "html";
    }
    if (leftKeys.some((k) => k !== "")) {
      out.leftKeys = leftKeys;
    }
    if (rightKeys.some((k) => k !== "")) {
      out.rightKeys = rightKeys;
    }
    if (leftHtml.some((h) => h != null)) {
      out.leftHtml = leftHtml;
    }
    if (rightHtml.some((h) => h != null)) {
      out.rightHtml = rightHtml;
    }
    if (q.matchLayout === "grid" || q.matchLayout === "drag") {
      out.matchLayout = q.matchLayout;
    }
    if (Array.isArray(q.images) && q.images.length > 0) {
      out.images = q.images;
    }
    attachLiteratureFields(out, q);
    return out;
  }

  if (q.type === "cloze_matching") {
    const rawChoices = Array.isArray(q.choices) ? q.choices : [];
    const choiceLabels = rawChoices.map((c) => {
      if (c && typeof c === "object" && typeof c.key === "string") {
        return { key: c.key.trim(), text: typeof c.text === "string" ? c.text : "" };
      }
      const s = String(c).trim();
      return { key: s, text: s };
    });
    const choiceKeys = choiceLabels.map((e) => e.key);
    const ca = q.correctAnswer;
    const clozeGaps =
      ca !== null && typeof ca === "object" && !Array.isArray(ca)
        ? Object.keys(ca).sort((a, b) => Number(a) - Number(b))
        : [];
    const out = {
      ...base,
      options: [],
      left: [],
      right: [],
      choices: choiceKeys,
      choiceLabels,
      clozeGaps,
    };
    if (typeof q.textBody === "string" && q.textBody.trim() !== "") {
      out.textBody = q.textBody;
    }
    if (typeof q.instructionHtml === "string" && q.instructionHtml.trim() !== "") {
      out.instructionHtml = q.instructionHtml.trim();
    }
    if (Array.isArray(q.questionRange) && q.questionRange.length) {
      out.questionRange = q.questionRange;
    }
    return out;
  }

  if (q.type === "sequence") {
    const sequenceItems = Array.isArray(q.items)
      ? q.items.map((i) => ({
          key: i && i.key != null ? String(i.key).trim() : "",
          text: i && typeof i.text === "string" ? i.text : "",
        }))
      : [];
    const out = {
      ...base,
      options: [],
      left: [],
      right: [],
      sequenceItems,
    };
    if (q.questionStemUseHtml === true) {
      out.questionStemUseHtml = true;
    }
    return out;
  }

  if (q.type === "multi_select") {
    const rawOpts = Array.isArray(q.options) ? q.options : [];
    const options = rawOpts.map((o) => (o && typeof o.text === "string" ? o.text : ""));
    const optionKeys = rawOpts.map((o) =>
      o && typeof o.key === "string" && o.key.trim() !== "" ? o.key.trim() : null
    );
    const optionImages = rawOpts.map((o) =>
      o && typeof o.image === "string" && o.image.trim() !== "" ? o.image : null
    );
    const hasOptionImages = optionImages.some((img) => img != null);
    const hasOptionKeys = optionKeys.some((k) => k != null);
    const out = {
      ...base,
      options,
      left: [],
      right: [],
    };
    if (hasOptionImages) out.optionImages = optionImages;
    if (hasOptionKeys) out.optionKeys = optionKeys;
    return out;
  }

  const rawOpts = Array.isArray(q.options) ? q.options : [];
  const useHtmlText = typeof q.htmlText === "string" && q.htmlText.trim() !== "";
  const questionStem = useHtmlText ? q.htmlText.trim() : questionTextForClient(q);
  const options = rawOpts.map((o) => (o && typeof o.text === "string" ? o.text : ""));
  const optionHtml = rawOpts.map((o) =>
    o && typeof o.html === "string" && o.html.trim() !== "" ? o.html.trim() : null
  );
  const optionKeys = rawOpts.map((o) =>
    o && typeof o.key === "string" && o.key.trim() !== "" ? o.key.trim() : null
  );
  const optionImages = rawOpts.map((o) =>
    o && typeof o.image === "string" && o.image.trim() !== "" ? o.image : null
  );
  const hasOptionImages = optionImages.some((img) => img != null);
  const hasOptionKeys = optionKeys.some((k) => k != null);
  const hasOptionHtml = optionHtml.some((h) => h != null);

  const out = {
    ...base,
    question: questionStem,
    options,
    left: [],
    right: [],
  };
  if (useHtmlText) {
    out.questionFormat = "html";
  }
  if (typeof q.instructionHtml === "string" && q.instructionHtml.trim() !== "") {
    out.instructionHtml = q.instructionHtml.trim();
  }
  if (Array.isArray(q.images) && q.images.length > 0) {
    out.images = q.images;
  }
  if (hasOptionHtml) {
    out.optionHtml = optionHtml;
  }
  if (hasOptionImages) {
    out.optionImages = optionImages;
  }
  if (hasOptionKeys) {
    out.optionKeys = optionKeys;
  }
  if (typeof q.questionTextAfterImage === "string" && q.questionTextAfterImage.trim() !== "") {
    out.questionAfterImage = q.questionTextAfterImage.trim();
  }
  if (q.questionStemUseHtml === true) {
    out.questionStemUseHtml = true;
  }
  attachLiteratureFields(out, q);
  return out;
}

module.exports = { normalizeQuestion };
