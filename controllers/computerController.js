/** Комп'ютери кабінету: реєстрація з сторінок учня та керування з адмінки. */
const mongoose = require("mongoose");
const Computer = require("../models/Computer");
const Session = require("../models/Session");
const { normalizeComputerNumber, touchComputer } = require("../helpers/computers");
const { emitToAdmin } = require("../helpers/realtime");

const ONLINE_MS = 75 * 1000; // комп'ютер «на зв'язку», якщо пінг був менше 75 с тому

/** POST /computer/register — { number, page } при відкритті сторінки входу / після зміни номера */
exports.registerComputer = async (req, res) => {
  try {
    const number = normalizeComputerNumber(req.body && req.body.number);
    if (!number) {
      return res.status(400).json({ success: false, message: "Вкажіть коректний номер комп'ютера (цифри або літери, до 12 символів)." });
    }
    const page = String((req.body && req.body.page) || "login").slice(0, 10);
    const c = await touchComputer(number, req, { lastPage: page });
    emitToAdmin("computer", { number });
    res.json({ success: true, number, blocked: !!(c && c.blocked) });
  } catch (err) {
    console.error("[registerComputer]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** POST /computer/ping — { number, page, sessionId } кожні ~30 с */
exports.pingComputer = async (req, res) => {
  try {
    const number = normalizeComputerNumber(req.body && req.body.number);
    if (!number) return res.status(400).json({ success: false });
    const extra = { lastPage: String((req.body && req.body.page) || "").slice(0, 10) };
    const sid = String((req.body && req.body.sessionId) || "");
    if (sid && mongoose.isValidObjectId(sid)) extra.lastSessionId = sid;
    const c = await touchComputer(number, req, extra);
    res.json({ success: true, blocked: !!(c && c.blocked) });
  } catch (err) {
    console.error("[pingComputer]", err);
    res.status(500).json({ success: false });
  }
};

function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), "uk", { numeric: true, sensitivity: "base" });
}

/** GET /admin/computers — список з поточним станом та сесією учня */
exports.getComputers = async (_req, res) => {
  try {
    const [computers, active] = await Promise.all([
      Computer.find().lean(),
      Session.find({ status: "active", computerNumber: { $ne: "" } })
        .select("userId computerNumber currentBlock inBreak startedAt answers questions.id")
        .populate("userId", "login surname name class")
        .sort({ startedAt: -1 })
        .lean(),
    ]);
    const byNumber = new Map();
    active.forEach((s) => {
      if (byNumber.has(s.computerNumber)) return; // остання сесія на комп'ютері
      const u = s.userId || {};
      const qCount = Array.isArray(s.questions) ? s.questions.length : 0;
      const answered = s.answers && typeof s.answers === "object" ? Object.keys(s.answers).length : 0;
      byNumber.set(s.computerNumber, {
        sessionId: String(s._id),
        login: u.login || "",
        fullName: `${u.surname || ""} ${u.name || ""}`.trim(),
        className: u.class || "",
        currentBlock: Number(s.currentBlock) || 1,
        inBreak: !!s.inBreak,
        answeredCount: answered,
        totalQuestions: qCount,
        progress: qCount ? Math.round((answered / qCount) * 100) : 0,
        startedAt: s.startedAt || null,
      });
    });
    const now = Date.now();
    const rows = computers
      .sort((a, b) => naturalCompare(a.number, b.number))
      .map((c) => {
        const last = c.lastSeenAt ? new Date(c.lastSeenAt).getTime() : 0;
        const session = byNumber.get(c.number) || null;
        return {
          id: String(c._id),
          number: c.number,
          note: c.note || "",
          blocked: !!c.blocked,
          online: last > 0 && now - last < ONLINE_MS,
          lastSeenAt: c.lastSeenAt || null,
          firstSeenAt: c.firstSeenAt || null,
          lastIp: c.lastIp || "",
          lastUserAgent: c.lastUserAgent || "",
          lastPage: c.lastPage || "",
          lastLogin: c.lastLogin || "",
          lastUserName: c.lastUserName || "",
          session,
        };
      });
    res.json({ success: true, computers: rows, serverTime: now });
  } catch (err) {
    console.error("[getComputers]", err);
    res.status(500).json({ success: false, message: "Не вдалося отримати комп'ютери" });
  }
};

/** POST /admin/computers — додати комп'ютер вручну { number, note } */
exports.createComputer = async (req, res) => {
  try {
    const number = normalizeComputerNumber(req.body && req.body.number);
    if (!number) return res.status(400).json({ success: false, message: "Вкажіть коректний номер комп'ютера." });
    if (await Computer.exists({ number })) {
      return res.status(409).json({ success: false, message: "Комп'ютер з таким номером уже є." });
    }
    const note = String((req.body && req.body.note) || "").trim().slice(0, 200);
    await Computer.create({ number, note });
    res.json({ success: true });
  } catch (err) {
    console.error("[createComputer]", err);
    res.status(500).json({ success: false, message: "Не вдалося додати комп'ютер" });
  }
};

/** POST /admin/computers/:id — { note?, blocked?, number? } */
exports.updateComputer = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    const set = {};
    if (typeof req.body.note === "string") set.note = req.body.note.trim().slice(0, 200);
    if (typeof req.body.blocked === "boolean") set.blocked = req.body.blocked;
    if (req.body.number != null) {
      const number = normalizeComputerNumber(req.body.number);
      if (!number) return res.status(400).json({ success: false, message: "Некоректний номер комп'ютера." });
      if (await Computer.exists({ number, _id: { $ne: id } })) {
        return res.status(409).json({ success: false, message: "Комп'ютер з таким номером уже є." });
      }
      set.number = number;
    }
    const c = await Computer.findByIdAndUpdate(id, { $set: set }, { new: true });
    if (!c) return res.status(404).json({ success: false, message: "Комп'ютер не знайдено" });
    emitToAdmin("computer", { number: c.number });
    res.json({ success: true });
  } catch (err) {
    console.error("[updateComputer]", err);
    res.status(500).json({ success: false, message: "Не вдалося змінити комп'ютер" });
  }
};

/** DELETE /admin/computers/:id */
exports.deleteComputer = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    await Computer.deleteOne({ _id: id });
    res.json({ success: true });
  } catch (err) {
    console.error("[deleteComputer]", err);
    res.status(500).json({ success: false, message: "Не вдалося видалити комп'ютер" });
  }
};
