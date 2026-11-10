const mongoose = require("mongoose");
const Period = require("../models/Period");

/** Навчальний рік за датою: вересень–серпень («2025/2026»). */
function academicYearLabel(date = new Date()) {
  const y = date.getFullYear();
  const start = date.getMonth() >= 8 ? y : y - 1;
  return `${start}/${start + 1}`;
}

let ensurePromise = null;

/**
 * Гарантує наявність хоча б одного періоду і прив'язує до нього старі дані (без periodId).
 * Виконується один раз на інстанс.
 */
function ensureDefaultPeriod() {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      const User = require("../models/User");
      const Session = require("../models/Session");
      let current = await Period.findOne({ isCurrent: true }).lean();
      if (!current) {
        current = await Period.findOne().sort({ createdAt: 1 }).lean();
        if (current) {
          await Period.updateOne({ _id: current._id }, { $set: { isCurrent: true } });
        } else {
          const created = await Period.create({
            year: academicYearLabel(),
            name: "Основна сесія",
            isCurrent: true,
          });
          current = created.toObject();
        }
      }
      // Старі дані без періоду → поточний період (разова міграція)
      await Promise.all([
        User.updateMany({ periodId: null }, { $set: { periodId: current._id } }),
        Session.updateMany({ periodId: null }, { $set: { periodId: current._id } }),
      ]);
      return current;
    })().catch((e) => {
      ensurePromise = null; // спробуємо знову при наступному запиті
      throw e;
    });
  }
  return ensurePromise;
}

async function getCurrentPeriodId() {
  const p = await Period.findOne({ isCurrent: true }).select("_id").lean();
  if (p) return p._id;
  const created = await ensureDefaultPeriod();
  return created._id;
}

/**
 * Період із запиту: `?period=<id>` (або body.period). "all"/порожньо → null (усі дані).
 * Некоректний id → null.
 */
function periodFromReq(req) {
  const raw = String((req.query && req.query.period) || (req.body && req.body.period) || "").trim();
  if (!raw || raw === "all") return null;
  return mongoose.isValidObjectId(raw) ? new mongoose.Types.ObjectId(raw) : null;
}

module.exports = { academicYearLabel, ensureDefaultPeriod, getCurrentPeriodId, periodFromReq };
