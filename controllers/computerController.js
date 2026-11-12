/**
 * Комп'ютери кабінету. Усе керується через WebSocket (Pusher):
 *  - присутність (хто на зв'язку) — канал presence-pc, адмінка бачить зміни миттєво;
 *  - зміни стану — події "computer" в admin-канал, прогрес — події "progress";
 *  - команди комп'ютерам (блокування, скидання номера) — події в канал exam-timer.
 */
const mongoose = require("mongoose");
const Computer = require("../models/Computer");
const Session = require("../models/Session");
const ComputerGroup = require("../models/ComputerGroup");
const { normalizeComputerNumber, touchComputer, isHiddenComputer } = require("../helpers/computers");
const rt = require("../helpers/realtime");
const { staffFromRequest } = require("../helpers/adminAuth");

const ONLINE_MS = 75 * 1000; // запасний критерій «на зв'язку», коли WebSocket вимкнено

/** Одна картка комп'ютера (однакова для списку й подій). */
function buildComputerRow(c, session, annulled) {
  const last = c.lastSeenAt ? new Date(c.lastSeenAt).getTime() : 0;
  return {
    id: String(c._id),
    number: c.number,
    note: c.note || "",
    groupId: c.groupId ? String(c.groupId) : "",
    blocked: !!c.blocked,
    online: last > 0 && Date.now() - last < ONLINE_MS, // лише запасний варіант; з WebSocket онлайн визначає присутність
    lastSeenAt: c.lastSeenAt || null,
    firstSeenAt: c.firstSeenAt || null,
    lastIp: c.lastIp || "",
    lastUserAgent: c.lastUserAgent || "",
    lastPage: c.lastPage || "",
    lastLogin: c.lastLogin || "",
    lastUserName: c.lastUserName || "",
    session: session || null,
    // нещодавно анульований тест на цьому ПК (поки немає нової активної сесії) — його можна розблокувати
    annulled: session ? null : annulled || null,
  };
}

const ANNULLED_SHOW_MS = 6 * 3600 * 1000;

function annulledFilter(extra) {
  return { status: "finished", annulled: true, finishedAt: { $gt: new Date(Date.now() - ANNULLED_SHOW_MS) }, ...extra };
}

function annulledBrief(s) {
  const u = s.userId || {};
  return {
    sessionId: String(s._id),
    login: u.login || "",
    fullName: `${u.surname || ""} ${u.name || ""}`.trim(),
    className: u.class || "",
    finishedAt: s.finishedAt || null,
  };
}

async function annulledSessionFor(number) {
  const s = await Session.findOne(annulledFilter({ computerNumber: number }))
    .select("userId finishedAt")
    .populate("userId", "login surname name class")
    .sort({ finishedAt: -1 })
    .lean();
  return s ? annulledBrief(s) : null;
}

/** Коротка інформація про активну сесію на комп'ютері (без читання питань). */
function sessionBrief(s) {
  const u = s.userId || {};
  const answered = s.answers && typeof s.answers === "object" ? Object.keys(s.answers).length : 0;
  const total = Number(s.questionsTotal) || 0;
  return {
    sessionId: String(s._id),
    login: u.login || "",
    fullName: `${u.surname || ""} ${u.name || ""}`.trim(),
    className: u.class || "",
    currentBlock: Number(s.currentBlock) || 1,
    inBreak: !!s.inBreak,
    paused: !!s.pausedAt,
    violations: Number(s.fullscreenExitCount) || 0, // попередження за вихід з повноекранного режиму
    answeredCount: answered,
    totalQuestions: total,
    progress: total ? Math.round((answered / total) * 100) : 0,
    startedAt: s.startedAt || null,
  };
}

async function activeSessionFor(number) {
  const s = await Session.findOne({ status: "active", computerNumber: number })
    .select("userId currentBlock inBreak pausedAt fullscreenExitCount startedAt answers questionsTotal")
    .populate("userId", "login surname name class")
    .sort({ startedAt: -1 })
    .lean();
  return s ? sessionBrief(s) : null;
}

/** Повна картка комп'ютера в адмінку (подія) — викликається з входу, старту сесії тощо. */
async function emitComputerState(number, extra) {
  try {
    if (!number || isHiddenComputer(number)) return;
    const c = await Computer.findOne({ number }).lean();
    if (!c) return;
    const session = await activeSessionFor(number);
    const annulled = session ? null : await annulledSessionFor(number);
    rt.emitToAdmin("computer", { ...buildComputerRow(c, session, annulled), ...(extra || {}) });
  } catch (e) {
    console.error("[emitComputerState]", e.message);
  }
}
exports.emitComputerState = emitComputerState;

/** POST /computer/register — { number, page } при відкритті сторінки входу */
exports.registerComputer = async (req, res) => {
  try {
    const number = normalizeComputerNumber(req.body && req.body.number);
    if (!number) {
      return res.status(400).json({ success: false, message: "Вкажіть коректний номер комп'ютера (цифри або літери, до 12 символів)." });
    }
    if (isHiddenComputer(number)) {
      // службовий номер: у список не додаємо, нічого не зберігаємо
      return res.json({ success: true, number, blocked: false, hidden: true });
    }
    const page = String((req.body && req.body.page) || "login").slice(0, 10);
    const c = await touchComputer(number, req, { lastPage: page });
    res.json({ success: true, number, blocked: !!(c && c.blocked) });
    emitComputerState(number);
  } catch (err) {
    console.error("[registerComputer]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/**
 * POST /realtime/auth — підтвердження підписки (форма від pusher-js: socket_id, channel_name, + параметри):
 *  - приватний канал адмінки та вхід у presence «як адмін» — лише з cookie адмінки;
 *  - presence для комп'ютера учня — за номером комп'ютера.
 */
exports.realtimeAuth = async (req, res) => {
  try {
    const socketId = String(req.body.socket_id || "");
    const channel = String(req.body.channel_name || "");
    if (!socketId) return res.status(403).json({ error: "forbidden" });

    if (channel === rt.ADMIN_CHANNEL) {
      if (!(await staffFromRequest(req))) return res.status(403).json({ error: "forbidden" });
      const auth = rt.authorizeAdminChannel(socketId);
      if (!auth) return res.status(503).json({ error: "realtime disabled" });
      return res.json(auth);
    }
    if (channel !== rt.PRESENCE_CHANNEL) return res.status(403).json({ error: "forbidden" });

    let presence;
    if (String(req.body.type || "") === "admin") {
      if (!(await staffFromRequest(req))) return res.status(403).json({ error: "forbidden" });
      presence = { user_id: `admin-${socketId}`, user_info: { t: "admin" } };
    } else {
      const number = normalizeComputerNumber(req.body.number);
      if (!number || isHiddenComputer(number)) return res.status(403).json({ error: "hidden" }); // 9019 у списку не показуємо
      presence = {
        user_id: number,
        user_info: {
          t: "pc",
          n: number,
          page: String(req.body.page || "").slice(0, 10),
          login: String(req.body.login || "").slice(0, 60),
          name: String(req.body.name || "").slice(0, 80),
          sid: String(req.body.sid || "").slice(0, 40),
        },
      };
    }
    const auth = rt.authorizePresence(socketId, channel, presence);
    if (!auth) return res.status(503).json({ error: "realtime disabled" });
    res.json(auth);
  } catch (err) {
    console.error("[realtimeAuth]", err);
    res.status(500).json({ error: "server" });
  }
};

/** GET /admin/computers — швидкий список (один легкий запит + активні сесії без питань) */
exports.getComputers = async (_req, res) => {
  try {
    const [computers, groups, active, annulledList] = await Promise.all([
      Computer.find().lean(),
      listGroups(),
      Session.find({ status: "active", computerNumber: { $ne: "" } })
        .select("userId computerNumber currentBlock inBreak pausedAt fullscreenExitCount startedAt answers questionsTotal")
        .populate("userId", "login surname name class")
        .sort({ startedAt: -1 })
        .lean(),
      Session.find(annulledFilter({ computerNumber: { $ne: "" } }))
        .select("userId computerNumber finishedAt")
        .populate("userId", "login surname name class")
        .sort({ finishedAt: -1 })
        .lean(),
    ]);
    const annulledByNumber = new Map();
    annulledList.forEach((s) => {
      if (!annulledByNumber.has(s.computerNumber)) annulledByNumber.set(s.computerNumber, annulledBrief(s));
    });
    const byNumber = new Map();
    active.forEach((s) => {
      if (!byNumber.has(s.computerNumber)) byNumber.set(s.computerNumber, sessionBrief(s));
    });
    const rows = computers
      .filter((c) => !isHiddenComputer(c.number))
      .sort((a, b) => String(a.number).localeCompare(String(b.number), "uk", { numeric: true, sensitivity: "base" }))
      .map((c) => buildComputerRow(c, byNumber.get(c.number), annulledByNumber.get(c.number)));
    res.set("Cache-Control", "no-store");
    res.json({ success: true, computers: rows, groups });
  } catch (err) {
    console.error("[getComputers]", err);
    res.status(500).json({ success: false, message: "Не вдалося отримати комп'ютери" });
  }
};

/* ===== Групи комп'ютерів ===== */

async function listGroups() {
  const groups = await ComputerGroup.find().lean();
  return groups
    .sort((a, b) => String(a.name).localeCompare(String(b.name), "uk", { numeric: true, sensitivity: "base" }))
    .map((g) => ({ id: String(g._id), name: g.name }));
}

function normalizeGroupName(value) {
  return String(value == null ? "" : value).trim().replace(/\s+/g, " ").slice(0, 40);
}

/** GET /admin/computer-groups */
exports.getComputerGroups = async (_req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json({ success: true, groups: await listGroups() });
  } catch (err) {
    console.error("[getComputerGroups]", err);
    res.status(500).json({ success: false, message: "Не вдалося отримати групи" });
  }
};

/** POST /admin/computer-groups — { name } */
exports.createComputerGroup = async (req, res) => {
  try {
    const name = normalizeGroupName(req.body && req.body.name);
    if (!name) return res.status(400).json({ success: false, message: "Вкажіть назву групи." });
    if (await ComputerGroup.exists({ name })) {
      return res.status(409).json({ success: false, message: "Група з такою назвою вже є." });
    }
    const g = await ComputerGroup.create({ name });
    res.json({ success: true, group: { id: String(g._id), name: g.name } });
  } catch (err) {
    console.error("[createComputerGroup]", err);
    res.status(500).json({ success: false, message: "Не вдалося створити групу" });
  }
};

/** POST /admin/computer-groups/:id — { name } (перейменувати) */
exports.updateComputerGroup = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    const name = normalizeGroupName(req.body && req.body.name);
    if (!name) return res.status(400).json({ success: false, message: "Вкажіть назву групи." });
    if (await ComputerGroup.exists({ name, _id: { $ne: id } })) {
      return res.status(409).json({ success: false, message: "Група з такою назвою вже є." });
    }
    const g = await ComputerGroup.findByIdAndUpdate(id, { $set: { name } }, { new: true }).lean();
    if (!g) return res.status(404).json({ success: false, message: "Групу не знайдено" });
    res.json({ success: true });
  } catch (err) {
    console.error("[updateComputerGroup]", err);
    res.status(500).json({ success: false, message: "Не вдалося змінити групу" });
  }
};

/** DELETE /admin/computer-groups/:id — комп'ютери групи лишаються, але вже без групи */
exports.deleteComputerGroup = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    await ComputerGroup.deleteOne({ _id: id });
    await Computer.updateMany({ groupId: id }, { $set: { groupId: null } });
    res.json({ success: true });
  } catch (err) {
    console.error("[deleteComputerGroup]", err);
    res.status(500).json({ success: false, message: "Не вдалося видалити групу" });
  }
};

/** POST /admin/computers — додати вручну { number, note } */
exports.createComputer = async (req, res) => {
  try {
    const number = normalizeComputerNumber(req.body && req.body.number);
    if (!number) return res.status(400).json({ success: false, message: "Вкажіть коректний номер комп'ютера." });
    if (isHiddenComputer(number)) {
      return res.status(400).json({ success: false, message: "Цей номер службовий і в список не додається." });
    }
    if (await Computer.exists({ number })) {
      return res.status(409).json({ success: false, message: "Комп'ютер з таким номером уже є." });
    }
    const note = String((req.body && req.body.note) || "").trim().slice(0, 200);
    await Computer.create({ number, note });
    res.json({ success: true });
    emitComputerState(number);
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
    const before = await Computer.findById(id).lean();
    if (!before) return res.status(404).json({ success: false, message: "Комп'ютер не знайдено" });

    const set = {};
    if (typeof req.body.note === "string") set.note = req.body.note.trim().slice(0, 200);
    if (typeof req.body.blocked === "boolean") set.blocked = req.body.blocked;
    if (req.body.groupId !== undefined) {
      const gid = String(req.body.groupId || "");
      if (!gid) set.groupId = null;
      else {
        if (!mongoose.isValidObjectId(gid) || !(await ComputerGroup.exists({ _id: gid }))) {
          return res.status(400).json({ success: false, message: "Групу не знайдено." });
        }
        set.groupId = gid;
      }
    }
    let renamedTo = "";
    if (req.body.number != null) {
      const number = normalizeComputerNumber(req.body.number);
      if (!number) return res.status(400).json({ success: false, message: "Некоректний номер комп'ютера." });
      if (isHiddenComputer(number)) return res.status(400).json({ success: false, message: "Цей номер службовий." });
      if (number !== before.number) {
        if (await Computer.exists({ number, _id: { $ne: id } })) {
          return res.status(409).json({ success: false, message: "Комп'ютер з таким номером уже є." });
        }
        set.number = number;
        renamedTo = number;
      }
    }
    const c = await Computer.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
    res.json({ success: true });

    // команди самому комп'ютеру — миттєво через WebSocket
    if (typeof set.blocked === "boolean" && set.blocked !== !!before.blocked) {
      rt.emitToStudents("pc-block", { number: c.number, blocked: !!c.blocked });
    }
    if (renamedTo) {
      // активні сесії переходять на новий номер, щоб прогрес лишився на тій самій картці
      await Session.updateMany({ status: "active", computerNumber: before.number }, { $set: { computerNumber: renamedTo } });
      rt.emitToStudents("pc-set", { from: before.number, to: renamedTo }); // ПК сам оновить номер у браузері
    }
    emitComputerState(c.number, renamedTo ? { previousNumber: before.number } : undefined);
  } catch (err) {
    console.error("[updateComputer]", err);
    res.status(500).json({ success: false, message: "Не вдалося змінити комп'ютер" });
  }
};

/** POST /admin/computers/:id/reset — попросити комп'ютер ввести номер заново */
exports.resetComputerNumber = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    const c = await Computer.findById(id).lean();
    if (!c) return res.status(404).json({ success: false, message: "Комп'ютер не знайдено" });
    rt.emitToStudents("pc-reset", { number: c.number });
    res.json({ success: true });
  } catch (err) {
    console.error("[resetComputerNumber]", err);
    res.status(500).json({ success: false, message: "Помилка сервера" });
  }
};

/** DELETE /admin/computers/:id */
exports.deleteComputer = async (req, res) => {
  try {
    const id = String(req.params.id || "");
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: "Некоректний id" });
    const c = await Computer.findByIdAndDelete(id).lean();
    res.json({ success: true });
    if (c) rt.emitToAdmin("computer-removed", { id, number: c.number });
  } catch (err) {
    console.error("[deleteComputer]", err);
    res.status(500).json({ success: false, message: "Не вдалося видалити комп'ютер" });
  }
};
