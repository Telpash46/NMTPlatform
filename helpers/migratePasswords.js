const User = require("../models/User");
const passwords = require("./passwords");

/**
 * Перетворює паролі, що лежать у базі відкритим текстом. Безпечно викликати при кожному старті.
 * Без PASSWORD_ENCRYPTION_KEY нічого не змінює.
 */
async function migratePasswords() {
  if (!passwords.hasEncryptionKey()) {
    console.warn(
      `[passwords] PASSWORD_ENCRYPTION_KEY не задано (щонайменше ${passwords.KEY_MIN_LENGTH} символи): ` +
        "наявні паролі не захищено, створювати й змінювати паролі учнів не можна."
    );
    return;
  }

  const users = await User.find().select("password role").lean();
  const ops = [];
  for (const u of users) {
    if (!passwords.needsProtection(u.password, u.role)) continue;
    const plain = passwords.revealPassword(u.password);
    if (!plain) continue;
    ops.push({
      updateOne: {
        // умова на старе значення: не затерти пароль, змінений під час міграції
        filter: { _id: u._id, password: u.password },
        update: { $set: { password: passwords.protectPassword(plain, u.role) } },
      },
    });
  }
  if (!ops.length) return;

  // напряму в колекцію: паролі ті самі, тож updatedAt і статистику не чіпаємо
  const result = await User.collection.bulkWrite(ops, { ordered: false });
  console.log(`[passwords] Захищено паролів: ${result.modifiedCount}.`);
}

module.exports = { migratePasswords };
