/**
 * Лічильники адмін-панелі зберігаються в MongoDB (спільні для всіх інстансів Vercel).
 * Будь-яка зміна User/Session збільшує `rev` (див. plugin нижче). При читанні:
 * rev збігається з computedRev → віддаємо готове значення одним запитом;
 * інакше перераховуємо і зберігаємо.
 */
const AdminStats = require("../models/AdminStats");

/** Підвищує ревізію даних. Повертає проміс — save()/update чекають запису ревізії. */
function bumpRev() {
  const p = AdminStats.updateOne({ _id: "singleton" }, { $inc: { rev: 1 } }, { upsert: true }).then(() => {
    refreshStats().catch(() => {}); // лічильники перераховуємо у фоні
  });
  return p.catch((e) => console.error("[adminStats] bump failed:", e.message));
}

const RELEVANT = [
  // сесії
  "status", "annulled", "adminReport", "subjectResults", "isActive", "role", "isFinished",
  "scores", "maxScores", "scoringBreakdown", "manualReview", "variant", "finishedAt",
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

async function computeStats() {
  const Session = require("../models/Session");
  const User = require("../models/User");
  const resultsFilter = {
    status: "finished",
    $or: [{ adminReport: { $ne: null } }, { subjectResults: { $ne: null } }],
  };
  const [students, active, results, annulled] = await Promise.all([
    User.countDocuments({
      isActive: { $ne: false },
      $or: [{ role: { $exists: false } }, { role: "student" }],
    }),
    Session.countDocuments({ status: "active" }),
    Session.countDocuments(resultsFilter),
    Session.countDocuments({ ...resultsFilter, annulled: true }),
  ]);
  return { students, active, results, annulled, finished: Math.max(0, results - annulled) };
}

let refreshing = null;
let rerun = false;

/** Перерахунок з коалесценцією одночасних викликів. */
function refreshStats() {
  if (refreshing) {
    rerun = true;
    return refreshing;
  }
  refreshing = (async () => {
    try {
      do {
        rerun = false;
        const doc = await AdminStats.findById("singleton").lean();
        const rev = doc ? doc.rev : 0;
        const stats = await computeStats();
        await AdminStats.updateOne(
          { _id: "singleton" },
          { $set: { stats, computedRev: rev, computedAt: new Date() } },
          { upsert: true }
        );
      } while (rerun);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function getStats() {
  let doc = await AdminStats.findById("singleton").lean();
  if (!doc || !doc.stats || doc.computedRev !== doc.rev) {
    await refreshStats();
    doc = await AdminStats.findById("singleton").lean();
  }
  return doc && doc.stats ? doc.stats : computeStats();
}

module.exports = { statsInvalidationPlugin, refreshStats, getStats, computeStats };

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
  const rev = await getRev();
  const keyHash = crypto.createHash("sha1").update(JSON.stringify(req.query || {})).digest("hex").slice(0, 24);
  const etag = `"${prefix}-${rev}-${keyHash}"`;
  res.set("Cache-Control", "private, no-cache"); // браузер завжди питає сервер, але отримує 304 без тіла
  res.set("ETag", etag);
  if (req.headers["if-none-match"] === etag) return res.status(304).end();

  const id = `${prefix}:${keyHash}`;
  try {
    const hit = await AdminCache.findById(id).lean();
    if (hit && hit.rev === rev && hit.payload) return res.json(hit.payload);
  } catch (e) {
    console.error("[adminCache] read failed:", e.message);
  }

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
  } else {
    res.removeHeader("ETag");
  }
  return res.status(status).json(payload);
}

module.exports.getRev = getRev;
module.exports.serveCached = serveCached;
