const Computer = require("../models/Computer");

/** Номер комп'ютера: до 12 символів (цифри, літери, дефіс), без пробілів, верхній регістр. */
function normalizeComputerNumber(value) {
  const s = String(value == null ? "" : value).trim().replace(/\s+/g, "").toUpperCase().slice(0, 12);
  return /^[0-9A-ZА-ЯІЇЄҐ-]{1,12}$/.test(s) ? s : "";
}

function clientIp(req) {
  const xf = String((req.headers && req.headers["x-forwarded-for"]) || "").split(",")[0].trim();
  return xf || (req.ip ? String(req.ip) : "");
}

/** Оновлює (або створює) запис комп'ютера. Повертає документ. */
async function touchComputer(number, req, extra = {}) {
  if (!number) return null;
  const set = {
    lastSeenAt: new Date(),
    lastIp: clientIp(req),
    lastUserAgent: String((req.headers && req.headers["user-agent"]) || "").slice(0, 300),
    ...extra,
  };
  return Computer.findOneAndUpdate(
    { number },
    { $set: set, $setOnInsert: { firstSeenAt: new Date() } },
    { upsert: true, new: true }
  ).lean();
}

async function isComputerBlocked(number) {
  if (!number) return false;
  const c = await Computer.findOne({ number }).select("blocked").lean();
  return !!(c && c.blocked);
}

module.exports = { normalizeComputerNumber, touchComputer, isComputerBlocked, clientIp };
