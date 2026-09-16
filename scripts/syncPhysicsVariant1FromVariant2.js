/**
 * Копіює зміст фізики variant 2 у variant 1 (ті самі умови, відповіді, htmlText, зображення тощо).
 * Унікальні поля: id (physics_N замість physics_v2_N), variant: 1, Mongo _id без змін.
 *
 * Запуск з nmt-backend: node scripts/syncPhysicsVariant1FromVariant2.js
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

async function main() {
  await connectDB();

  for (let n = 1; n <= 20; n++) {
    const srcId = `physics_v2_${n}`;
    const tgtId = `physics_${n}`;

    const src = await Question.findOne({ id: srcId, subject: "physics", variant: 2 }).lean();
    const tgt = await Question.findOne({ id: tgtId, subject: "physics", variant: 1 }).lean();

    if (!src) {
      console.error(`SKIP: джерело не знайдено ${srcId}`);
      continue;
    }
    if (!tgt) {
      console.error(`SKIP: ціль не знайдена ${tgtId}`);
      continue;
    }

    const { _id: _srcOid, createdAt: _ca, updatedAt: _ua, ...rest } = src;
    const replacement = {
      ...rest,
      _id: tgt._id,
      id: tgtId,
      variant: 1,
    };

    await Question.replaceOne({ _id: tgt._id }, replacement, { runValidators: true });
    console.log(`OK ${tgtId} <= ${srcId}`);
  }

  await disconnectDB();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
