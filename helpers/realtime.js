/**
 * Прогрес учнів у реальному часі через безкоштовний WebSocket-сервіс Pusher Channels (sandbox-план).
 * Vercel не тримає постійні WebSocket-з'єднання, тому сервер лише ПУБЛІКУЄ події, а браузер адмінки
 * підключається до Pusher напряму і отримує їх миттєво.
 *
 * Потрібні змінні середовища (Vercel → Settings → Environment Variables):
 *   PUSHER_APP_ID, PUSHER_KEY, PUSHER_SECRET, PUSHER_CLUSTER
 * Без них все вимкнено, і адмінка працює як раніше (опитування раз на кілька секунд).
 *
 * Канал адмінки приватний (префікс private-): підписку підтверджує сервер лише для тих, хто увійшов в адмінку
 * (POST /realtime/auth). Канал учнів публічний — у його подіях лише числа й id сесії.
 */
const CHANNEL = "private-admin-progress";
const STUDENT_CHANNEL = "exam-timer"; // публічний канал для сторінки учня (таймер, дострокове завершення)

let pusherInstance; // undefined = ще не ініціалізовано; false = вимкнено
function getPusher() {
  if (pusherInstance !== undefined) return pusherInstance || null;
  const { PUSHER_APP_ID, PUSHER_KEY, PUSHER_SECRET, PUSHER_CLUSTER } = process.env;
  if (!PUSHER_APP_ID || !PUSHER_KEY || !PUSHER_SECRET || !PUSHER_CLUSTER) {
    pusherInstance = false;
    return null;
  }
  try {
    const Pusher = require("pusher");
    pusherInstance = new Pusher({
      appId: PUSHER_APP_ID,
      key: PUSHER_KEY,
      secret: PUSHER_SECRET,
      cluster: PUSHER_CLUSTER,
      useTLS: true,
    });
  } catch (e) {
    console.error("[realtime] pusher недоступний:", e.message);
    pusherInstance = false;
  }
  return pusherInstance || null;
}

/** Публічна частина налаштувань для браузера (ключ Pusher не секретний). */
function getPublicConfig() {
  const enabled = !!getPusher();
  return enabled
    ? { enabled: true, key: process.env.PUSHER_KEY, cluster: process.env.PUSHER_CLUSTER, channel: CHANNEL }
    : { enabled: false };
}

function emit(event, payload, channel = CHANNEL) {
  const p = getPusher();
  if (!p) return;
  try {
    const task = Promise.resolve(p.trigger(channel, event, payload)).catch((e) =>
      console.error("[realtime] trigger failed:", e.message)
    );
    // на Vercel дочекатись відправки після відповіді клієнту
    try {
      require("@vercel/functions").waitUntil(task);
    } catch (_) {
      /* локально — просто fire-and-forget */
    }
  } catch (e) {
    console.error("[realtime] emit failed:", e.message);
  }
}

const lastEmit = new Map(); // sessionId -> timestamp (обмеження частоти в межах інстансу)
const MIN_GAP_MS = 400;

function buildProgressPayload(doc) {
  const questions = Array.isArray(doc.questions) ? doc.questions : [];
  const raw = doc.answers;
  const keys = raw instanceof Map ? [...raw.keys()] : raw && typeof raw === "object" ? Object.keys(raw) : [];
  const answered = new Set(keys.map(String));
  const next = questions.find((q) => q && !answered.has(String(q.id))) || questions[questions.length - 1] || null;
  const total = questions.length;
  return {
    sessionId: String(doc._id),
    userId: doc.userId ? String(doc.userId._id || doc.userId) : "",
    status: doc.status,
    annulled: !!doc.annulled,
    computerNumber: doc.computerNumber || "",
    currentBlock: Number(doc.currentBlock) || 1,
    inBreak: !!doc.inBreak,
    answeredCount: answered.size,
    totalQuestions: total,
    progress: total > 0 ? Math.round((answered.size / total) * 100) : 0,
    currentQuestionNumber: next ? next.questionNumber ?? null : null,
    currentQuestionSubject: next ? next.subject ?? null : null,
    currentQuestionText: next ? String(next.questionText || next.question || "").slice(0, 160) : null,
    at: Date.now(),
  };
}

function publishSession(doc, forceEvent) {
  if (!doc || !getPusher()) return;
  const id = String(doc._id);
  const finished = doc.status === "finished" || doc.isFinished === true || doc.annulled === true;
  const event = forceEvent || (finished ? "finished" : "progress");
  const now = Date.now();
  if (event === "progress" && now - (lastEmit.get(id) || 0) < MIN_GAP_MS) return;
  lastEmit.set(id, now);
  if (lastEmit.size > 2000) lastEmit.clear();
  emit(event, buildProgressPayload(doc));
}

/** Mongoose-плагін для Session: подія при збереженні відповіді, старті та завершенні. */
function realtimeSessionPlugin(schema) {
  schema.pre("save", function () {
    this.$locals.rtIsNew = this.isNew;
    this.$locals.rtStatusChanged = this.isModified("status") || this.isModified("annulled") || this.isModified("isFinished");
    this.$locals.rtProgressChanged = this.isModified("answers") || this.isModified("currentBlock") || this.isModified("inBreak");
  });
  schema.post("save", function (doc) {
    const l = doc.$locals || {};
    if (l.rtIsNew || l.rtStatusChanged || l.rtProgressChanged) publishSession(doc);
  });
  // saveAnswer використовує findOneAndUpdate({ new: true })
  schema.post("findOneAndUpdate", function (doc) {
    if (doc) publishSession(doc);
  });
}

/** Налаштування для сторінки учня (канал таймера). */
function getStudentConfig() {
  const c = getPublicConfig();
  return c.enabled ? { ...c, channel: STUDENT_CHANNEL } : c;
}

/** Подія всім учням: { event, payload }. Лише числа й id сесії. */
function emitToStudents(event, payload) {
  emit(event, payload, STUDENT_CHANNEL);
}


/**
 * Авторизація каналу присутствия (presence-pc): кожен комп'ютер входить у канал зі своїм номером,
 * адмінка бачить, хто на зв'язку, миттєво (member_added / member_removed) без опитування.
 * Повертає { auth, channel_data } або null, якщо Pusher вимкнено.
 */
function authorizePresence(socketId, channelName, presenceData) {
  const p = getPusher();
  if (!p) return null;
  return p.authorizeChannel(socketId, channelName, presenceData);
}

const PRESENCE_CHANNEL = "presence-pc";

/** Підпис для приватного каналу адмінки; null, якщо Pusher вимкнено. */
function authorizeAdminChannel(socketId) {
  const p = getPusher();
  if (!p) return null;
  return p.authorizeChannel(socketId, CHANNEL);
}
/** Подія для адмінки (приватний канал private-admin-progress). */
function emitToAdmin(event, payload) {
  emit(event, payload, CHANNEL);
}

module.exports = {
  realtimeSessionPlugin,
  getPublicConfig,
  getStudentConfig,
  emitToStudents,
  emitToAdmin,
  publishSession,
  authorizePresence,
  authorizeAdminChannel,
  PRESENCE_CHANNEL,
  ADMIN_CHANNEL: CHANNEL,
};
