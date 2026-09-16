/**
 * Службові акаунти: без anti-cheat fullscreen і з довільним предметом блоку 2 на старті сесії.
 * Логіни (нижній регістр) + role !== student у Mongo.
 */
const SERVICE_LOGINS = new Set(["admin", "test", "dev", "tester"]);

function isServiceAccountUser(userLike) {
  if (!userLike || typeof userLike !== "object") return false;
  const login = String(userLike.login ?? userLike.username ?? "").trim().toLowerCase();
  if (SERVICE_LOGINS.has(login)) return true;
  const role = userLike.role;
  if (role == null || String(role).trim() === "") return false;
  return String(role).trim().toLowerCase() !== "student";
}

module.exports = {
  SERVICE_LOGINS,
  isServiceAccountUser,
};
