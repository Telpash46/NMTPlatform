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

/** Постійний ідентифікатор браузера (генерується на клієнті, зберігається в localStorage). */
function normalizeDeviceId(value) {
  const s = String(value == null ? "" : value).trim();
  return /^[A-Za-z0-9-]{8,64}$/.test(s) ? s : "";
}

/**
 * Той самий ПК (за deviceId) прийшов з іншим номером — переносимо його стару картку на новий номер,
 * а не створюємо нову. Якщо картка з новим номером уже є, ПК «переїжджає» в неї, а стара зникає.
 */
async function moveDeviceToNumber(deviceId, number) {
  const old = await Computer.findOne({ deviceId, number: { $ne: number } }).lean();
  if (!old) return;
  const Session = require("../models/Session");
  const rt = require("./realtime");
  const target = await Computer.findOne({ number }).lean();
  if (!target) {
    try {
      await Computer.updateOne({ _id: old._id }, { $set: { number } });
    } catch (e) {
      if (!(e && e.code === 11000)) throw e;
      return moveDeviceToNumber(deviceId, number); // картку з цим номером щойно створили паралельно
    }
  } else {
    // нотатку й блокування не губимо
    const carry = {};
    if (!target.note && old.note) carry.note = old.note;
    if (old.blocked && !target.blocked) carry.blocked = true;
    if (!target.groupId && old.groupId) carry.groupId = old.groupId;
    if (Object.keys(carry).length) await Computer.updateOne({ _id: target._id }, { $set: carry });
    await Computer.deleteOne({ _id: old._id });
    rt.emitToAdmin("computer-removed", { id: String(old._id), number: old.number });
  }
  // активна сесія лишається на картці цього ж ПК
  await Session.updateMany({ status: "active", computerNumber: old.number }, { $set: { computerNumber: number } });
}

/** Оновлює (або створює) запис комп'ютера. Для службових номерів нічого не робить. */
async function touchComputer(number, req, extra = {}) {
  if (!number || isHiddenComputer(number)) return null;
  const deviceId = normalizeDeviceId(req.body && req.body.deviceId);
  const set = {
    lastSeenAt: new Date(),
    lastIp: clientIp(req),
    lastUserAgent: String((req.headers && req.headers["user-agent"]) || "").slice(0, 300),
    ...extra,
  };
  if (deviceId) {
    set.deviceId = deviceId;
    try {
      await moveDeviceToNumber(deviceId, number);
    } catch (e) {
      console.error("[touchComputer] move", e.message);
    }
  }
  const upsert = () =>
    Computer.findOneAndUpdate(
      { number },
      { $set: set, $setOnInsert: { firstSeenAt: new Date() } },
      { upsert: true, new: true }
    ).lean();
  try {
    return await upsert();
  } catch (e) {
    if (e && e.code === 11000) return upsert(); // паралельний запит щойно створив цю картку
    throw e;
  }
}

async function isComputerBlocked(number) {
  if (!number || isHiddenComputer(number)) return false;
  const c = await Computer.findOne({ number }).select("blocked").lean();
  return !!(c && c.blocked);
}

module.exports = { normalizeComputerNumber, touchComputer, isComputerBlocked, isHiddenComputer, clientIp };
