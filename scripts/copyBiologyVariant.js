/**
 * Копіює всі питання біології з variant=1 у variant=2 (ідентичний вміст, інший variant).
 * Спочатку видаляє існуючі документи subject=biology, variant=2.
 *
 * У колекції subject зберігається slug: "biology" (не укр. «біологія»).
 *
 * З каталогу nmt-backend:
 *   node scripts/copyBiologyVariant.js
 *
 * Змінні: MONGODB_URI (або .env).
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

const SUBJECT = "biology";
const VARIANT_FROM = 1;
const VARIANT_TO = 2;

/**
 * @param {Record<string, unknown>} doc — результат .lean()
 * @returns {Record<string, unknown>}
 */
function stripForInsert(doc) {
  const out = { ...doc };
  delete out._id;
  delete out.__v;
  delete out.createdAt;
  delete out.updatedAt;
  return out;
}

async function main() {
  try {
    await connectDB();

    const source = await Question.find({ subject: SUBJECT, variant: VARIANT_FROM })
      .lean()
      .exec();

    const found = Array.isArray(source) ? source.length : 0;
    console.log(`[copyBiologyVariant] Знайдено питань (subject=${SUBJECT}, variant=${VARIANT_FROM}): ${found}`);

    const del = await Question.deleteMany({ subject: SUBJECT, variant: VARIANT_TO });
    console.log(`[copyBiologyVariant] Видалено старих записів (variant=${VARIANT_TO}): ${del.deletedCount}`);

    if (found === 0) {
      console.log("[copyBiologyVariant] Вставлено нових записів: 0");
      return;
    }

    const toInsert = source.map((doc) => ({
      ...stripForInsert(doc),
      variant: VARIANT_TO,
    }));

    const inserted = await Question.insertMany(toInsert, { ordered: true });
    const insertedCount = Array.isArray(inserted) ? inserted.length : 0;
    console.log(`[copyBiologyVariant] Вставлено нових записів (variant=${VARIANT_TO}): ${insertedCount}`);
  } catch (err) {
    console.error("[copyBiologyVariant] Помилка:", err && err.message ? err.message : err);
    process.exitCode = 1;
  } finally {
    try {
      await disconnectDB();
    } catch (e) {
      console.warn("[copyBiologyVariant] disconnect:", e && e.message ? e.message : e);
    }
  }
}

main();
