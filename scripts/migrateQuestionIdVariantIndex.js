/**
 * Замінює унікальний індекс лише на `id` на складений унікальний (id + subject + variant),
 * щоб однакові id (наприклад geography_1) могли існувати для варіантів 1 і 2.
 *
 * Одноразово: node scripts/migrateQuestionIdVariantIndex.js
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

async function main() {
  await connectDB();
  const col = Question.collection;
  try {
    await col.dropIndex("id_1");
    console.log("[migrate] dropped index id_1");
  } catch (e) {
    if (e && (e.code === 27 || e.codeName === "NamespaceNotFound" || e.message.includes("index not found"))) {
      console.log("[migrate] id_1 already absent:", e.message);
    } else {
      throw e;
    }
  }
  await Question.syncIndexes();
  console.log("[migrate] syncIndexes OK");
  await disconnectDB();
}

main().catch((e) => {
  console.error("[migrate] Помилка:", e.message || e);
  process.exit(1);
});
