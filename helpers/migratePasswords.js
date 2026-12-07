const User = require("../models/User");
const { isPasswordHash, hashPassword } = require("./passwords");

async function migrateLegacyPasswords() {
  const cursor = User.find({}).select("password").cursor();
  let migrated = 0;
  for await (const user of cursor) {
    if (isPasswordHash(user.password)) continue;
    user.password = await hashPassword(String(user.password ?? ""));
    await user.save();
    migrated += 1;
  }
  if (migrated) console.log(`[passwords] Migrated ${migrated} legacy password(s) to scrypt hashes.`);
}

module.exports = { migrateLegacyPasswords };
