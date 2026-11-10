/**
 * Лічильники адмін-панелі зберігаються в MongoDB (спільні для всіх інстансів Vercel).
 * Будь-яка зміна User/Session збільшує `rev` (див. plugin нижче). При читанні:
 * rev збігається з computedRev → віддаємо готове значення одним запитом;
 * інакше перераховуємо і зберігаємо.
 */
const AdminStats = require("../models/AdminStats");

function bumpRev() {
  // fire-and-forget: помилка статистики не має ламати основну операцію
  AdminStats.updateOne({ _id: "singleton" }, { $inc: { rev: 1 } }, { upsert: true })
    .then(() => refreshStats().catch(() => {}))
    .catch((e) => console.error("[adminStats] bump failed:", e.message));
}

const RELEVANT = ["status", "annulled", "adminReport", "subjectResults", "isActive", "role", "isFinished"];

/** Mongoose plugin: позначає статистику застарілою лише після релевантних змін. */
function statsInvalidationPlugin(schema) {
  // документи: save()
  schema.pre("save", function () {
    this.$locals.statsDirty = this.isNew || RELEVANT.some((p) => this.isModified(p));
  });
  schema.post("save", function () {
    if (this.$locals.statsDirty) bumpRev();
  });
  schema.post("deleteOne", { document: true, query: false }, bumpRev);

  // запити з оновленням: перевіряємо, чи зачіпають релевантні поля
  ["updateOne", "updateMany", "findOneAndUpdate", "findOneAndReplace", "replaceOne"].forEach((h) => {
    schema.pre(h, function () {
      if (h === "replaceOne" || h === "findOneAndReplace") { this.__statsDirty = true; return; }
      let upd = "";
      try { upd = JSON.stringify(this.getUpdate() || {}); } catch (_) { upd = "status"; }
      this.__statsDirty = RELEVANT.some((p) => upd.includes('"' + p + '"'));
    });
    schema.post(h, function () {
      if (this.__statsDirty) bumpRev();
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
