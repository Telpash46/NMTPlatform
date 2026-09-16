/**
 * Оновлення контенту фізики variant 2: зображення №11, HTML-умова №12 (нотація ядра),
 * matchLayout drag для №13–14.
 *
 * Запуск з nmt-backend: node scripts/applyPhysicsV2Updates.js
 */

require("dotenv").config({ path: require("path").join(__dirname, "../.env") });

const { connectDB, disconnectDB } = require("../config/db");
const Question = require("../models/Question");

const Q12_HTML =
  "Під час ядерної реакції внаслідок опромінювання нейтронами атом " +
  '<span class="physics-nuclide"><sup>198</sup><sub>80</sub></span>Hg утрачає протон. ' +
  "Укажіть протонне (зарядове) число хімічного елемента, атом якого утворюється в цій реакції.";

async function main() {
  await connectDB();

  const u11 = await Question.updateOne(
    { id: "physics_v2_11", subject: "physics", variant: 2 },
    { $set: { imagePath: "/images/question_bank/physics_11.png" } }
  );
  console.log("physics_v2_11 imagePath:", u11.modifiedCount);

  const u12 = await Question.updateOne(
    { id: "physics_v2_12", subject: "physics", variant: 2 },
    { $set: { htmlText: Q12_HTML } }
  );
  console.log("physics_v2_12 htmlText:", u12.modifiedCount);

  const u13 = await Question.updateOne(
    { id: "physics_v2_13", subject: "physics", variant: 2 },
    { $set: { matchLayout: "drag" } }
  );
  console.log("physics_v2_13 matchLayout:", u13.modifiedCount);

  const u14 = await Question.updateOne(
    { id: "physics_v2_14", subject: "physics", variant: 2 },
    { $set: { matchLayout: "drag" } }
  );
  console.log("physics_v2_14 matchLayout:", u14.modifiedCount);

  await disconnectDB();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
