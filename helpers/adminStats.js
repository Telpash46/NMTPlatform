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
    Session.countDocuments({ ...scope, status: "active" }),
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

async function serveCachedInner(req, res, handler, prefix) {
  const { rcGet, rcSet } = require("./runtimeCache");
  const fresh = String((req.query && req.query.fresh) || "") === "1"; // ручне оновлення: кеш пропускаємо
  const q = { ...(req.query || {}) };
  delete q.fresh;
  const keyHash = crypto.createHash("sha1").update(JSON.stringify(q)).digest("hex").slice(0, 24);
  const id = `${prefix}:${keyHash}`;
  const inm = req.headers["if-none-match"];
  res.set("Cache-Control", "private, no-cache"); // браузер завжди питає сервер, але отримує 304 без тіла

  // 1) Кеш Vercel — без звернення до MongoDB
  if (!fresh) {
    const entry = await rcGet(id);
    if (entry && entry.etag && entry.payload) {
      res.set("ETag", entry.etag);
      if (inm === entry.etag) return res.status(304).end();
      return res.json(entry.payload);
    }
  }

  // 2) Кеш у БД за ревізією даних
  const rev = await getRev();
  const etag = `"${prefix}-${rev}-${keyHash}"`;
  res.set("ETag", etag);
  if (!fresh && inm === etag) return res.status(304).end();

  if (!fresh) {
    try {
      const hit = await AdminCache.findById(id).lean();
      if (hit && hit.rev === rev && hit.payload) {
        await rcSet(id, { etag, payload: hit.payload });
        return res.json(hit.payload);
      }
    } catch (e) {
      console.error("[adminCache] read failed:", e.message);
    }
  }

  // 3) Рахуємо заново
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
    // у кеш Vercel кладемо, лише якщо за час розрахунку ревізія не змінилась
    try {
      if ((await getRev()) === rev) await rcSet(id, { etag, payload });
    } catch (_) {}
  } else {
    res.removeHeader("ETag");
  }
  return res.status(status).json(payload);
}

module.exports.getRev = getRev;
module.exports.serveCached = serveCached;
module.exports.bumpRev = bumpRev;
