const Computer = require("../models/Computer");

/** Номер комп'ютера: до 12 символів (цифри, літери, дефіс), без пробілів, верхній регістр. */
function normalizeComputerNumber(value) {
  const s = String(value == null ? "" : value).trim().replace(/\s+/g, "").toUpperCase().slice(0, 12);
  return /^[0-9A-ZА-ЯІЇЄҐ-]{1,12}$/.test(s) ? s : "";
}

// Службові номери, які не потрапляють у список комп'ютерів адмінки (через кому в NMT_HIDDEN_COMPUTERS)
const HIDDEN_COMPUTERS = new Set(
  String(process.env.NMT_HIDDEN_COMPUTERS || "9019")
    .split(",")
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean)
);

function isHiddenComputer(number) {
  return HIDDEN_COMPUTERS.has(String(number || "").toUpperCase());
}

function clientIp(req) {
  const xf = String((req.headers && req.headers["x-forwarded-for"]) || "").split(",")[0].trim();
  return xf || (req.ip ? String(req.ip) : "");
}

/** Оновлює (або створює) запис комп'ютера. Для службових номерів нічого не робить. */
async function touchComputer(number, req, extra = {}) {
  if (!number || isHiddenComputer(number)) return null;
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
  if (!number || isHiddenComputer(number)) return false;
  const c = await Computer.findOne({ number }).select("blocked").lean();
  return !!(c && c.blocked);
}

module.exports = { normalizeComputerNumber, touchComputer, isComputerBlocked, isHiddenComputer, clientIp };
