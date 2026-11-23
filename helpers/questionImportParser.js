/**
 * Парсер імпортованого тексту тесту → чорновики питань для прев'ю в адмінці.
 * Нічого не зберігає в БД: фінальну валідацію робить buildQuestionFields().
 */

const { SUBJECT_SLUG_TO_DISPLAY, SUBJECT_DISPLAY_TO_SLUG } = require("./subjectSlugs");

const UA_MARKS = ["А", "Б", "В", "Г", "Д", "Е", "Є", "Ж", "З"];
const EN_MARKS = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
const SUPPORTED_TYPES = new Set([
  "single_choice",
  "multi_select",
  "open_numeric",
  "number",
  "matching",
  "sequence",
  "cloze_matching",
  "structured_open",
]);

const UA_TO_LATIN = {
  А: "A",
  Б: "B",
  В: "C",
  Г: "D",
  Д: "E",
  Е: "F",
  Є: "G",
  Ж: "H",
  З: "I",
};

function str(v, max = 20000) {
  return typeof v === "string" ? v.slice(0, max) : v == null ? "" : String(v).slice(0, max);
}

function normalizeOptionKey(raw) {
  const ch = str(raw, 12).trim().toUpperCase();
  if (UA_TO_LATIN[ch]) return UA_TO_LATIN[ch];
  if (/^[A-I]$/.test(ch)) return ch;
  if (/^[1-9]$/.test(ch)) return String.fromCharCode(64 + Number(ch));
  return "";
}

function normalizePossibleKeys(raw) {
  return str(raw, 500)
    .split(/[\s,;:+]+/)
    .map(normalizeOptionKey)
    .filter(Boolean);
}

function keyPool(subject) {
  return subject === "english" ? EN_MARKS : UA_MARKS;
}

function subjectFromLabel(label) {
  const raw = str(label, 120).trim();
  if (!raw) return "";
  if (Object.prototype.hasOwnProperty.call(SUBJECT_SLUG_TO_DISPLAY, raw)) return raw;
  if (Object.prototype.hasOwnProperty.call(SUBJECT_DISPLAY_TO_SLUG, raw)) return SUBJECT_DISPLAY_TO_SLUG[raw];
  const lowered = raw.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(SUBJECT_SLUG_TO_DISPLAY, lowered)) return lowered;
  return "";
}

function canonKey(raw, pool, items) {
  const s = str(raw, 300).trim();
  if (!s) return "";
  const latin = normalizeOptionKey(s);
  if (latin) {
    const idx = latin.charCodeAt(0) - 65;
    return pool[idx] || "";
  }
  const byText = (items || []).findIndex((it) => String(it.text || "").trim().toLowerCase() === s.toLowerCase());
  return byText >= 0 ? pool[byText] || "" : "";
}

/** Універсальний список рядків: AI може повернути рядки, об'єкти або { text, image, html }. */
function rawItems(value) {
  const list = Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value) : [];
  return list
    .map((raw) => {
      if (raw == null) return null;
      if (typeof raw !== "object") {
        const text = str(raw, 5000)
          .replace(/^\s*(?:[*✓+]\s*)?[A-IА-ДЄЖЗa-iа-дєжз1-9]\s*[.)]:?\s*/, "")
          .trim();
        return text ? { text, key: "" } : null;
      }
      const text = str(raw.text || raw.question || raw.value || raw.title || "", 5000).trim();
      if (!text) return null;
      return {
        text,
        key: str(raw.key || "", 12),
        image: str(raw.image || "", 600),
        html: str(raw.html || "", 20000),
        correct: !!(raw.correct || raw.isCorrect || raw.is_correct),
      };
    })
    .filter(Boolean)
    .slice(0, 30);
}

function withCanonicalKeys(items, pool) {
  return items.map((it, i) => {
    const row = { key: pool[i] || String(i + 1), text: it.text };
    if (it.image) row.image = it.image;
    if (it.html) row.html = it.html;
    return row;
  });
}

function parsePairString(raw) {
  const out = {};
  const re = /(\d{1,2})\s*[-–—:=]\s*([A-IА-ДЄЖЗа-иа-дєжз1-9]+)/gi;
  let match;
  while ((match = re.exec(str(raw, 2000)))) out[match[1]] = match[2];
  return out;
}

function rawCorrectMap(raw) {
  if (!raw) return {};
  if (typeof raw === "string") return parsePairString(raw);
  if (Array.isArray(raw)) {
    const out = {};
    raw.forEach((pair) => {
      if (!pair || typeof pair !== "object") return;
      const k = str(pair.key || pair.left || pair[0], 12).trim();
      const v = str(pair.value || pair.right || pair.correct || pair[1], 300).trim();
      if (k && v) out[k] = v;
    });
    return out;
  }
  if (typeof raw === "object") {
    const out = {};
    Object.entries(raw).forEach(([k, v]) => {
      out[k] = v && typeof v === "object" ? str(v.value || v.key || v.correct || "", 300) : str(v, 300);
    });
    return out;
  }
  return {};
}

/**
 * Нормалізує чорновик (евристика або відповідь AI) до форми, яку розуміє
 * buildQuestionFields() та існуючий редактор питань.
 */
function normalizeImportedQuestion(raw, opts = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const singleSubjectMode = !!opts.singleSubjectMode;
  const fallbackSubject = str(opts.subject || "", 40).trim();
  let subject = singleSubjectMode ? fallbackSubject : subjectFromLabel(input.subject) || fallbackSubject;
  const reasons = [];
  if (!subject) reasons.push("не визначено предмет");

  let type = str(input.type || "", 40).trim();
  if (type === "number") type = "open_numeric";
  if (!SUPPORTED_TYPES.has(type)) {
    reasons.push("невідомий тип питання — задайте тип вручну");
    type = "single_choice";
  }

  const questionText = str(input.questionText || input.question || input.text || input.stem || "", 20000)
    .replace(/^\s*(?:Завдання|Question|Q)\s*\d{1,3}\s*[.)]\s*/i, "")
    .trim();
  if (!questionText) reasons.push("порожня умова питання");

  const draft = {
    subject,
    type,
    questionText,
    options: [],
    correctAnswer: "",
    isActive: input.isActive !== false,
    needsReview: false,
    reviewReasons: reasons,
    sourceNumber: Number(input.sourceNumber) > 0 ? Number(input.sourceNumber) : undefined,
  };

  const pool = keyPool(subject);
  let correctRaw = input.correctAnswer !== undefined ? input.correctAnswer : input.answer;

  if (type === "single_choice" || type === "multi_select") {
    const src = rawItems(input.options || input.answers || input.choices);
    if (src.length < 2) reasons.push("потрібно щонайменше два варіанти відповіді");
    draft.options = withCanonicalKeys(src, pool);

    let correctKeys = [];
    if (correctRaw && typeof correctRaw === "object" && !Array.isArray(correctRaw)) {
      correctKeys = Object.entries(correctRaw)
        .filter(([, v]) => !!v)
        .map(([k]) => canonKey(k, pool, src));
    } else if (Array.isArray(correctRaw)) {
      correctKeys = correctRaw.map((x) => canonKey(x, pool, src));
    } else {
      correctKeys = normalizePossibleKeys(correctRaw).map((k) => {
        const idx = k.charCodeAt(0) - 65;
        return pool[idx] || "";
      });
    }
    if (correctKeys.length === 0) {
      src.forEach((it, i) => {
        if (it.correct) correctKeys.push(pool[i]);
      });
    }
    correctKeys = [...new Set(correctKeys.filter(Boolean))];
    if (correctKeys.length === 0) reasons.push("не вказано правильну відповідь");
    if (correctKeys.length > 1 && type === "single_choice") {
      type = "multi_select";
      draft.type = type;
      reasons.push("кілька правильних варіантів — тип змінено на «Кілька варіантів»");
    }
    draft.correctAnswer = type === "multi_select" ? correctKeys : correctKeys[0] || "";
    return finishDraft(draft, reasons);
  }

  if (type === "open_numeric") {
    const answer = str(correctRaw, 200).trim().replace(",", ".");
    if (!answer) reasons.push("не вказано правильну відповідь");
    draft.correctAnswer = answer;
    draft.unit = str(input.unit || "", 40).trim();
    return finishDraft(draft, reasons);
  }

  if (type === "matching") {
    const leftSrc = rawItems(input.leftItems || input.left || input.rows);
    const rightSrc = rawItems(input.rightItems || input.right || input.variants);
    if (leftSrc.length < 2 || rightSrc.length < 2) reasons.push("для відповідності потрібно щонайменше два рядки й два варіанти");
    draft.leftItems = leftSrc.map((it, i) => ({ key: String(i + 1), text: it.text }));
    draft.rightItems = withCanonicalKeys(rightSrc, pool);

    const map = rawCorrectMap(correctRaw);
    const pairs = {};
    leftSrc.forEach((left, i) => {
      const leftKey = String(i + 1);
      let value = "";
      for (const [k, v] of Object.entries(map)) {
        if (String(k).trim() === leftKey || String(k).trim().toLowerCase() === left.text.trim().toLowerCase()) {
          value = canonKey(v, pool, rightSrc);
          break;
        }
      }
      if (!value && left.correct) value = canonKey(left.key, pool, rightSrc);
      if (!value) reasons.push(`не вказано пару для рядка ${leftKey}`);
      pairs[leftKey] = value;
    });
    draft.correctAnswer = pairs;
    return finishDraft(draft, reasons);
  }

  if (type === "sequence") {
    const src = rawItems(input.items || input.sequence || input.elements);
    if (src.length < 2) reasons.push("послідовність має містити щонайменше два елементи");
    draft.items = withCanonicalKeys(src, pool);

    let order = [];
    if (Array.isArray(correctRaw)) order = correctRaw.map((x) => canonKey(x, pool, src));
    else if (correctRaw && typeof correctRaw === "object") {
      order = Object.entries(correctRaw)
        .sort((a, b) => Number(a[1]) - Number(b[1]) || String(a[0]).localeCompare(String(b[0])))
        .map(([k]) => canonKey(k, pool, src));
    } else {
      order = str(correctRaw, 500).split(/[\s,;→>]+/).map((x) => canonKey(x, pool, src));
    }
    order = order.filter(Boolean);
    if (order.length !== src.length || new Set(order).size !== order.length) {
      reasons.push("вкажіть правильний порядок для всіх елементів послідовності");
    }
    draft.correctAnswer = order;
    return finishDraft(draft, reasons);
  }

  if (type === "cloze_matching") {
    draft.choices = Array.isArray(input.choices) ? input.choices.slice(0, 30) : [];
    draft.textBody = str(input.textBody || input.text || "", 50000);
    draft.correctAnswer = rawCorrectMap(correctRaw);
    if (draft.choices.length === 0) reasons.push("для тексту з пропусками потрібен список варіантів");
    if (Object.keys(draft.correctAnswer).length === 0) reasons.push("не вказано відповіді для пропусків");
    return finishDraft(draft, reasons);
  }

  // structured_open
  const subsRaw = Array.isArray(input.subQuestions || input.subs)
    ? input.subQuestions || input.subs
    : [];
  const map = rawCorrectMap(correctRaw);
  draft.subQuestions = subsRaw.slice(0, 20).map((s, i) => {
    const item = s && typeof s === "object" ? s : { question: s };
    const key = str(item.key || "", 12).trim() || String(i + 1);
    const answer = str(item.correctAnswer || item.answer || map[key] || "", 200).trim();
    if (!answer) reasons.push(`не вказано відповідь для підпитання ${key}`);
    return { key, question: str(item.question || item.text || "", 5000).trim(), correctAnswer: answer };
  });
  if (draft.subQuestions.length === 0) reasons.push("додайте хоча б одне підпитання");
  draft.correctAnswer = Object.fromEntries(draft.subQuestions.map((s) => [s.key, s.correctAnswer]));
  return finishDraft(draft, reasons);
}

function finishDraft(draft, reasons) {
  draft.reviewReasons = [...new Set(reasons.filter(Boolean))];
  draft.needsReview = draft.reviewReasons.length > 0;
  return draft;
}

function cleanLine(line) {
  return str(line, 20000)
    .replace(/\*\*|__|`/g, "")
    .replace(/^[\s>]+\|?\s*/, "")
    .trim();
}

function splitQuestionBlocks(text) {
  const lines = str(text, 1_500_000).split("\n");
  const blocks = [];
  let current = null;
  let prevBlank = true;
  // «1.» завжди початок питання; «1)» — лише після порожнього рядка,
  // інакше це нумеровані варіанти у завданні на відповідність.
  const startRe = /^\s*(?:(?:Завдання|Question|Q)\s*)?(\d{1,3})\s*([.)])\s+(.+)$/i;
  const explicitRe = /^\s*(?:Завдання|Question|Q)\s*\d{1,3}\s*[.)]/i;
  const headerRe = /^(?:Предмет|Subject)\s*[:–—-]|^Встановіть відповідність|^Зіставте|^(?:Тест|Test|Варіант|Variant)\b/i;

  for (const line of lines) {
    const match = line.match(startRe);
    const startsQuestion =
      !!match &&
      (explicitRe.test(line) || match[2] === "." || !current || (match[2] === ")" && prevBlank));
    if (startsQuestion) {
      if (current && current.lines.join("\n").trim()) blocks.push(current);
      current = { number: Number(match[1]), lines: [cleanLine(line.replace(startRe, "$3"))] };
    } else if (current) {
      current.lines.push(line);
    } else if (line.trim() && !headerRe.test(line.trim())) {
      current = { number: blocks.length + 1, lines: [cleanLine(line)] };
    }
    prevBlank = !line.trim();
  }
  if (current && current.lines.join("\n").trim()) blocks.push(current);
  return blocks;
}

/** Евристичний розбір «людського» тексту: 1. Умова / А) варіант / Відповідь: А. */
function parseQuestionsFromText(text, opts = {}) {
  const headerLine = str(text, 1_500_000)
    .split("\n")
    .find((line) => /^(?:Предмет|Subject)\s*[:–—-]/i.test(line.trim()));
  const headerMatch = headerLine && headerLine.trim().match(/^(?:Предмет|Subject)\s*[:–—-]\s*(.+)$/i);
  const context = {
    subject: str(opts.subject || "", 40).trim() || (headerMatch ? subjectFromLabel(headerMatch[1]) : ""),
    singleSubjectMode: !!opts.singleSubjectMode,
  };
  const blocks = splitQuestionBlocks(text);
  const questions = blocks.map((block) => {
    const lines = block.lines.map((l) => str(l, 20000).replace(/\s+$/, ""));
    let questionText = lines.shift() || "";
    let explicitAnswer = "";
    let subject = context.subject;
    const options = [];
    const pairs = [];
    const marked = new Set();

    const answerRe = /^(?:Правильна(?:\s+відповідь)?|Відповідь|Answer|Correct)\s*[:–—-]?\s*(.+)$/i;
    const subjectRe = /^(?:Предмет|Subject)\s*[:–—-]\s*(.+)$/i;
    const optionRe = /^\s*([*✓+]\s*)?([A-IА-ДЄЖЗа-дєжз]|[1-9])\s*[.)]:?[-\s]*(.+)$/;
    const pairRe = /^\s*(\d{1,2})\s*[.)]\s*(.+?)[ \t]{2,}([A-IА-ДЄЖЗа-дєжз])\s*[.)]\s*(.+)$/;

    for (const line of lines) {
      const trimmed = cleanLine(line);
      if (!trimmed) continue;

      const subjectMatch = trimmed.match(subjectRe);
      if (subjectMatch) {
        const detected = subjectFromLabel(subjectMatch[1]);
        if (detected && !context.singleSubjectMode) subject = detected;
        continue;
      }

      const answerMatch = trimmed.match(answerRe);
      if (answerMatch) {
        explicitAnswer = answerMatch[1].trim();
        continue;
      }

      const pairMatch = trimmed.match(pairRe);
      if (pairMatch) {
        pairs.push({
          left: pairMatch[2].trim().slice(0, 5000),
          rightKey: normalizeOptionKey(pairMatch[3]),
          rightText: pairMatch[4].trim().slice(0, 5000),
        });
        continue;
      }

      const optionMatch = trimmed.match(optionRe);
      if (optionMatch) {
        const marker = optionMatch[1] || "";
        const key = normalizeOptionKey(optionMatch[2]);
        const optionText = optionMatch[3].trim();
        if (!key || !optionText) continue;
        if (options.some((o) => o.key === key)) continue;
        options.push({ key, text: optionText.slice(0, 5000), correct: /[*✓+]/.test(marker) });
        if (/[*✓+]/.test(marker)) marked.add(key);
        continue;
      }

      questionText += ` ${trimmed}`;
    }

    if (pairs.length >= 2) {
      return normalizeImportedQuestion(
        {
          subject,
          type: "matching",
          questionText: questionText.trim().slice(0, 20000),
          leftItems: pairs.map((p, i) => ({ key: String(i + 1), text: p.left })),
          rightItems: pairs.map((p) => ({ key: p.rightKey, text: p.rightText })),
          correctAnswer: Object.fromEntries(pairs.map((p, i) => [String(i + 1), p.rightKey])),
          sourceNumber: block.number,
        },
        context
      );
    }

    const hasNumericAnswer = !options.length && !!explicitAnswer;
    const type = options.length > 0 ? "single_choice" : hasNumericAnswer ? "open_numeric" : "single_choice";
    return normalizeImportedQuestion(
      {
        subject,
        type,
        questionText: questionText.trim().slice(0, 20000),
        options,
        correctAnswer: explicitAnswer || (marked.size ? [...marked] : ""),
        sourceNumber: block.number,
      },
      context
    );
  });

  const warnings = [];
  if (questions.length === 0) warnings.push("Не знайдено жодного питання. Перевірте формат документа.");
  const bad = questions.filter((q) => q.needsReview).length;
  if (bad) warnings.push(`У ${bad} питання(ях) є пропуски — перевірте їх у прев'ю.`);
  return { questions, warnings };
}

module.exports = {
  normalizeImportedQuestion,
  parseQuestionsFromText,
  normalizeOptionKey,
  subjectFromLabel,
  UA_MARKS,
  EN_MARKS,
};
