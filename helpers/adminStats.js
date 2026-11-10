/**
 * Лічильники адмін-панелі зберігаються в MongoDB (спільні для всіх інстансів Vercel).
 * Будь-яка зміна User/Session збільшує `rev` (див. plugin нижче). При читанні:
 * rev збігається з computedRev → віддаємо готове значення одним запитом;
 * інакше перераховуємо і зберігаємо.
 */
const AdminStats = require("../models/AdminStats");

/** Підвищує ревізію даних. Повертає проміс — save()/update чекають запису ревізії. */
function bumpRev() {
  const p = AdminStats.updateOne({ _id: "singleton" }, { $inc: { rev: 1 } }, { upsert: true }).then(() =>
    // після запису ревізії скидаємо кеш Vercel (за тегом) — наступний запит порахує дані заново
    require("./runtimeCache").rcInvalidate()
  );
  return p.catch((e) => console.error("[adminStats] bump failed:", e.message));
}

const RELEVANT = [
  // сесії
  "status", "annulled", "adminReport", "subjectResults", "isActive", "role", "isFinished",
  "scores", "maxScores", "scoringBreakdown", "manualReview", "variant", "finishedAt", "periodId",
  // користувачі (відображаються в рядках результатів / списку учнів)
  "name", "surname", "class", "login", "electiveSubject", "password",
];

/** Mongoose plugin: позначає статистику застарілою лише після релевантних змін. */
function statsInvalidationPlugin(schema) {
  // документи: save()
  schema.pre("save", function () {
    this.$locals.statsDirty = this.isNew || RELEVANT.some((p) => this.isModified(p));
  });
  schema.post("save", function () {
    if (this.$locals.statsDirty) return bumpRev();
  });
  schema.post("deleteOne", { document: true, query: false }, bumpRev);

  // запити з оновленням: перевіряємо, чи зачіпають релевантні поля
  ["updateOne", "updateMany", "findOneAndUpdate", "findOneAndReplace", "replaceOne"].forEach((h) => {
    schema.pre(h, function () {
      if (h === "replaceOne" || h === "findOneAndReplace") { this.__statsDirty = true; return; }
      let upd = "";
      try { upd = JSON.stringify(this.getUpdate() || {}); } catch (_) { upd = "status"; }
      this.__statsDirty = RELEVANT.some((p) => upd.includes('"' + p));
    });
    schema.post(h, function () {
      if (this.__statsDirty) return bumpRev();
    });
  });
  // видалення / масові вставки завжди змінюють лічильники
  ["insertMany", "deleteMany", "findOneAndDelete"].forEach((h) => schema.post(h, bumpRev));
  schema.post("deleteOne", { document: false, query: true }, bumpRev);
}

/** Лічильники для одного періоду (periodId=null — усі дані). */
async function computeStats(periodId) {
  const Session = require("../models/Session");
  const User = require("../models/User");
  const scope = periodId ? { periodId } : {};
  const resultsFilter = {
    ...scope,
    status: "finished",
    $or: [{ adminReport: { $ne: null } }, { subjectResults: { $ne: null } }],
  };
  const [students, active, results, annulled] = await Promise.all([
    User.countDocuments({
      ...scope,
      isActive: { $ne: false },
      $or: [{ role: { $exists: false } }, { role: "student" }],
    }),
    Session.countDocuments({ status: "active" }), // активні сесії — «наживо», незалежно від вибраного періоду
    Session.countDocuments(resultsFilter),
    Session.countDocuments({ ...resultsFilter, annulled: true }),
  ]);
  return { students, active, results, annulled, finished: Math.max(0, results - annulled) };
}

/** Лічильники періоду з кешу за ревізією (перераховуються лише після змін даних). */
async function getStats(periodId) {
  const rev = await getRev();
  const id = `statsdata:${periodId ? String(periodId) : "all"}`;
  try {
    const hit = await AdminCache.findById(id).lean();
    if (hit && hit.rev === rev && hit.payload) return hit.payload;
  } catch (_) {}
  const stats = await computeStats(periodId);
  await AdminCache.updateOne({ _id: id }, { $set: { rev, payload: stats, at: new Date() } }, { upsert: true }).catch(
    () => {}
  );
  return stats;
}

module.exports = { statsInvalidationPlugin, getStats, computeStats };

// ===== Кеш відповідей за ревізією даних =====
const crypto = require("crypto");
const AdminCache = require("../models/AdminCache");

async function getRev() {
  const doc = await AdminStats.findById("singleton").select("rev").lean();
  return doc && doc.rev ? doc.rev : 0;
}

/**
 * Віддає відповідь з кешу в БД, якщо дані не змінювались (ревізія та сама);
 * інакше рахує handler, зберігає і віддає. Додатково працює 304 за ETag (браузер не качає повторно).
 * Кеш приватний (`private`): не потрапляє в спільний CDN, бо в даних є облікові дані учнів.
 */
async function serveCached(req, res, handler, prefix) {
  try {
    return await serveCachedInner(req, res, handler, prefix);
  } catch (e) {
    console.error("[serveCached]", prefix, e);
    if (!res.headersSent) res.status(500).json({ success: false, message: "Помилка сервера" });
  }
}

// Скільки секунд запис кешу Vercel вважається «свіжим» без перевірки в БД
const CACHE_TRUST_MS = 30 * 1000;
// Скільки чекаємо відповіді БД під час перевірки ревізії; далі віддаємо останній відомий кеш
const REV_CHECK_TIMEOUT_MS = 3500;

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

function contentHash(payload) {
  // поле ms (час розрахунку) змінюється щоразу — у хеш не входить
  const { ms, ...rest } = payload || {};
  return crypto.createHash("sha1").update(JSON.stringify(rest)).digest("hex").slice(0, 20);
}

/**
 * Сама вирішує, звідки брати дані:
 *  1) Кеш Vercel є і перевірявся менше 30 с тому → віддаємо одразу, БД не чіпаємо.
 *  2) Кеш є, але «старший» → порівнюємо ревізію даних в БД з ревізією запису (один маленький запит):
 *       збігається → кеш актуальний, продовжуємо йому довіру;
 *       не збігається → дані змінились, рахуємо з БД;
 *       БД не відповідає → віддаємо останній відомий кеш (краще застаріле, ніж помилка).
 *  3) Кешу немає → кеш у БД за ревізією, або повний розрахунок.
 * ETag = хеш вмісту: якщо після перерахунку дані ті самі, браузер отримає 304.
 */
async function serveCachedInner(req, res, handler, prefix) {
  const { rcGet, rcSet } = require("./runtimeCache");
  const fresh = String((req.query && req.query.fresh) || "") === "1"; // ручне оновлення: кеш пропускаємо
  const q = { ...(req.query || {}) };
  delete q.fresh;
  const keyHash = crypto.createHash("sha1").update(JSON.stringify([q, req.params || {}])).digest("hex").slice(0, 24);
  const id = `${prefix}:${keyHash}`;
  const inm = req.headers["if-none-match"];
  res.set("Cache-Control", "private, no-cache"); // браузер завжди питає сервер, але отримує 304 без тіла

  const sendEntry = (entry, source) => {
    res.set("ETag", entry.etag);
    res.set("X-Data-Source", source);
    if (inm === entry.etag) return res.status(304).end();
    return res.json(entry.payload);
  };

  // 1–2) Кеш Vercel
  if (!fresh) {
    const entry = await rcGet(id);
    if (entry && entry.etag && entry.payload) {
      if (Date.now() - (entry.checkedAt || 0) < CACHE_TRUST_MS) return sendEntry(entry, "cache");
      try {
        const rev = await withTimeout(getRev(), REV_CHECK_TIMEOUT_MS);
        if (rev === entry.rev) {
          entry.checkedAt = Date.now();
          await rcSet(id, entry);
          return sendEntry(entry, "cache-verified");
        }
        // ревізія інша → падаємо нижче на перерахунок
      } catch (_) {
        return sendEntry(entry, "cache-stale"); // БД недоступна — віддаємо останнє, що знаємо
      }
    }
  }

  // 3) БД: ревізія та кеш у БД
  const rev = await getRev();

  if (!fresh) {
    try {
      const hit = await AdminCache.findById(id).lean();
      if (hit && hit.rev === rev && hit.payload) {
        const entry = { etag: `"${contentHash(hit.payload)}"`, payload: hit.payload, rev, checkedAt: Date.now() };
        await rcSet(id, entry);
        return sendEntry(entry, "db-cache");
      }
    } catch (e) {
      console.error("[adminCache] read failed:", e.message);
    }
  }

  // Рахуємо заново
  let status = 200;
  let payload = null;
  const proxy = {
    status(c) { status = c; return this; },
    json(b) { payload = b; return this; },
    set() { return this; },
  };
  await handler(req, proxy);
  if (status === 200 && payload && payload.success) {
    // зберігаємо під ревізією, зчитаною ДО обчислення: якщо дані змінились під час розрахунку — наступний запит перерахує
    await AdminCache.updateOne({ _id: id }, { $set: { rev, payload, at: new Date() } }, { upsert: true }).catch((e) =>
      console.error("[adminCache] write failed:", e.message)
    );
    const entry = { etag: `"${contentHash(payload)}"`, payload, rev, checkedAt: Date.now() };
    // у кеш Vercel кладемо, лише якщо за час розрахунку ревізія не змінилась
    try {
      if ((await getRev()) === rev) await rcSet(id, entry);
    } catch (_) {}
    return sendEntry(entry, fresh ? "db-fresh" : "db");
  }
  return res.status(status).json(payload);
}

module.exports.getRev = getRev;
module.exports.serveCached = serveCached;
module.exports.bumpRev = bumpRev;
