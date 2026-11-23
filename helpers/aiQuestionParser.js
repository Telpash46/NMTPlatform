/**
 * Опційний розбір питань через Groq (OpenAI-сумісний Chat Completions API).
 * Ключ ніколи не потрапляє у браузер: виклик іде лише з сервера.
 * Якщо ключа немає або AI недоступний, контролер використовує евристичний парсер.
 */

const { normalizeImportedQuestion, UA_MARKS, EN_MARKS } = require("./questionImportParser");

const DEFAULT_MODEL = "openai/gpt-oss-20b";
const DEFAULT_BASE_URL = "https://api.groq.com/openai/v1";

function intEnv(name, fallback, min, max) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback;
}

/**
 * Два жорсткі ліміти:
 *  1) Vercel вбиває функцію (~SIGKILL 137), якщо запит триває понад ліміт тарифу;
 *  2) безкоштовний Groq дає 8000 TPM — сума вхідних токенів + max_completion_tokens
 *     має бути меншою за це значення, інакше приходить 413 "Request too large".
 * Дефолти підібрані так, щоб укластися в обидва. Більші значення — тільки для Dev Tier.
 */
const MAX_AI_TEXT_CHARS = intEnv("GROQ_MAX_TEXT_CHARS", 10_000, 2_000, 30_000);
const TIMEOUT_MS = intEnv("GROQ_TIMEOUT_MS", 8_000, 1_000, 25_000);
const MAX_COMPLETION_TOKENS = intEnv("GROQ_MAX_TOKENS", 2_000, 500, 4_000);

/**
 * gpt-oss — reasoning-модель: токени міркувань зараховуються до max_completion_tokens.
 * За замовчуванням (medium) при ліміті 2000 відповідь може бути порожньою:
 * content: "", finish_reason: "length". Тому явно ставимо найменші зусилля.
 */
const REASONING_EFFORT = ["low", "medium", "high"].includes(
  String(process.env.GROQ_REASONING_EFFORT || "").trim().toLowerCase()
)
  ? String(process.env.GROQ_REASONING_EFFORT).trim().toLowerCase()
  : "low";

function aiConfig() {
  const key = String(process.env.GROQ_API_KEY || "").trim();
  const disabled = String(process.env.QUESTION_IMPORT_AI || "").toLowerCase() === "off";
  return {
    available: !!key && !disabled,
    key,
    model: String(process.env.GROQ_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL,
    baseUrl: String(process.env.GROQ_BASE_URL || DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL,
    disabled,
  };
}

function extractJson(content) {
  const raw = String(content || "").trim();
  const fenced = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const start = fenced.search(/[[{]/);
  if (start < 0) throw new Error("AI не повернув JSON");
  const opening = fenced[start];
  const closing = opening === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < fenced.length; i++) {
    const ch = fenced[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === opening) depth += 1;
    else if (ch === closing) {
      depth -= 1;
      if (depth === 0) return fenced.slice(start, i + 1);
    }
  }
  return fenced.slice(start);
}

/**
 * Якщо модель впирається в ліміт токенів, JSON буває обрізаний.
 * Дістаємо всі завершені об'єкти питань, щоб не втрачати весь документ.
 */
function parseQuestionsJson(content) {
  const raw = extractJson(content);
  try {
    return { value: JSON.parse(raw), repaired: false };
  } catch (_) {
    /* пробуємо відновити */
  }
  const start = raw.indexOf("[");
  if (start < 0) throw new Error("AI не повернув валідний JSON");
  const objects = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let from = -1;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") {
      if (depth === 0) from = i;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && from >= 0) {
        objects.push(raw.slice(from, i + 1));
        from = -1;
      }
    } else if (ch === "]" && depth === 0) {
      break;
    }
  }
  if (!objects.length) throw new Error("AI не повернув валідний JSON");
  return { value: JSON.parse(`[${objects.join(",")}]`), repaired: true };
}

function systemPrompt(opts) {
  const subject = opts.subject ? ` Предмет уже відомий: ${opts.subject}.` : "";
  const marks = opts.subject === "english" ? EN_MARKS.join(", ") : UA_MARKS.join(", ");
  return `Ти помічник адміністратора НМТ. Перетвори текст документа з тестом на структурований JSON.
Правила:
- Поверни ТІЛЬКИ валідний JSON: {"questions":[...]}. Без пояснень і markdown. Пиши мінімізовано: без відступів і зайвих перенесень рядків, щоб не витрачати токени.
- Кожне питання: {"subject","type","questionText","options","correctAnswer","unit","leftItems","rightItems","items","subQuestions","choices","textBody"}.
- subject — один із: ukr_language, math, history, english, ukr_literature, chemistry, physics, geography, biology. Якщо в тексті є назва предмету — використай її.${subject}
- type — single_choice, multi_select, open_numeric, matching, sequence або structured_open.
- options/leftItems/rightItems/items — масив об'єктів {"key","text"}. Ключі ${marks}. Для matching ключі лівих рядків — 1,2,3…
- correctAnswer: для single_choice — рядок-ключ (наприклад "Б"); для multi_select — масив ключів; для open_numeric — рядок із числом; для matching — об'єкт {"1":"А"}; для sequence — масив ключів у правильному порядку; для structured_open — об'єкт {"1":"відповідь"}.
- Якщо правильна відповідь явно не вказана в тексті, не вигадуй її: постав correctAnswer: "" і додай "needsReview": true та "reviewReasons": ["не вказано правильну відповідь"].
- Зберігай Ukrainian text без перекладу. Не виправляй зміст питань, лише структуруй текст.`;
}

/** @returns {{available:boolean, model?:string, questions:Array, warnings:string[], error?:string}} */
async function parseQuestionsWithAi(text, opts = {}) {
  const config = aiConfig();
  if (!config.available) {
    return { available: false, questions: [], warnings: [] };
  }
  const source = String(text || "").slice(0, MAX_AI_TEXT_CHARS);
  if (!source.trim()) return { available: true, model: config.model, questions: [], warnings: [] };
  if (String(text || "").length > MAX_AI_TEXT_CHARS) {
    return {
      available: true,
      model: config.model,
      questions: [],
      warnings: [
        `Документ надто великий для ШІ (ліміт ${MAX_AI_TEXT_CHARS} символів через TPM-обмеження Groq) — використано евристичний розбір.`,
      ],
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${config.key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        max_completion_tokens: MAX_COMPLETION_TOKENS,
        // Без цього gpt-oss витрачає весь бюджет на reasoning і повертає content: "".
        reasoning_effort: REASONING_EFFORT,
        include_reasoning: false,
        // Гарантує валідний JSON навіть якщо модель додасть пояснення.
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt(opts) },
          { role: "user", content: `Текст документа:\n\n${source}` },
        ],
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Groq ${res.status}: ${detail.slice(0, 300)}`);
    }
    const payload = await res.json();
    const choice = payload && payload.choices && payload.choices[0];
    const message = (choice && choice.message) || {};
    const content = message.content || "";
    if (!String(content).trim()) {
      const reasoning = Number(
        payload?.usage?.completion_tokens_details?.reasoning_tokens || 0
      );
      const finishedByLength = choice && choice.finish_reason === "length";
      throw new Error(
        finishedByLength
          ? `ШІ витратив увесь бюджет токенів на міркування (${reasoning} reasoning-токенів, ліміт ${MAX_COMPLETION_TOKENS}). Зменшіть GROQ_MAX_TEXT_CHARS або збільште GROQ_MAX_TOKENS.`
          : "ШІ повернув порожню відповідь"
      );
    }
    const { value: parsed, repaired } = parseQuestionsJson(content);
    const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.questions) ? parsed.questions : [];
    const questions = list
      .map((raw, i) =>
        normalizeImportedQuestion({ ...(raw || {}), sourceNumber: Number(raw && raw.sourceNumber) || i + 1 }, opts)
      )
      .filter((q) => q.questionText);
    const warnings = [];
    if (repaired) warnings.push("ШІ повернув неповний JSON — відновлено завершені питання.");
    if (!questions.length) warnings.push("ШІ не знайшов питань у документі.");
    return { available: true, model: config.model, questions, warnings };
  } catch (err) {
    return {
      available: true,
      model: config.model,
      questions: [],
      warnings: [],
      error: (err && err.message) || "Помилка запиту до Groq",
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  aiConfig,
  parseQuestionsWithAi,
  MAX_AI_TEXT_CHARS,
  AI_TIMEOUT_MS: TIMEOUT_MS,
  MAX_COMPLETION_TOKENS,
};
