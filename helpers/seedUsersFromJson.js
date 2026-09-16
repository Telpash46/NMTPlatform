const fs = require("fs");
const path = require("path");
const User = require("../models/User");

/**
 * Імпорт користувачів з data/users.json у MongoDB (upsert за login).
 * Безпечно викликати при кожному старті сервера.
 */
async function seedUsersFromJson() {
  const usersPath = path.join(__dirname, "../data/users.json");
  if (!fs.existsSync(usersPath)) {
    return;
  }

  let list;
  try {
    const raw = fs.readFileSync(usersPath, "utf8").trim();
    if (!raw) return;
    list = JSON.parse(raw);
  } catch (err) {
    console.error("[seed-users] Не вдалося прочитати users.json:", err.message);
    return;
  }

  if (!Array.isArray(list)) return;

  for (const u of list) {
    const login = String(u.username || u.login || "").trim().toLowerCase();
    if (!login) continue;

    const legacyUserId =
      u.id !== undefined && u.id !== null && !Number.isNaN(Number(u.id))
        ? Number(u.id)
        : undefined;

    const roleRaw = u.role != null && String(u.role).trim() !== "" ? String(u.role).trim().toLowerCase() : undefined;

    await User.findOneAndUpdate(
      { login },
      {
        login,
        password: String(u.password ?? ""),
        name: String(u.name ?? "").trim() || "—",
        surname: String(u.surname ?? "").trim() || "—",
        class: String(u.class ?? "").trim() || "—",
        electiveSubject: String(u.electiveSubject ?? "").trim(),
        ...(roleRaw ? { role: roleRaw } : {}),
        ...(legacyUserId !== undefined ? { legacyUserId } : {}),
      },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }

  console.log("[seed-users] Користувачі з users.json синхронізовані з MongoDB.");
}

module.exports = { seedUsersFromJson };
