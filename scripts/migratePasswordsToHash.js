/**
 * One-time migration: hash all user passwords that are still stored as plain text.
 * Run: node scripts/migratePasswordsToHash.js
 */
require("dotenv").config();
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const User = require("../models/User");

const BCRYPT_ROUNDS = 10;

async function main() {
  await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI || "", {
    family: 4,
  });
  const users = await User.find({}).select("_id login password");
  let migrated = 0;
  let skipped = 0;
  for (const u of users) {
    const pw = String(u.password || "");
    if (!pw) {
      skipped++;
      continue;
    }
    if (pw.startsWith("$2a$") || pw.startsWith("$2b$") || pw.startsWith("$2y$")) {
      skipped++;
      continue;
    }
    u.password = await bcrypt.hash(pw, BCRYPT_ROUNDS);
    await u.save();
    migrated++;
    console.log(`[migrate] hashed password for ${u.login} (${u._id})`);
  }
  console.log(`Done. Migrated: ${migrated}, skipped (already hashed/empty): ${skipped}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
