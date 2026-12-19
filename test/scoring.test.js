const test = require("node:test");
const assert = require("node:assert");
const { scoreWholeTest } = require("../services/scoringService");

test("одна правильна й одна хибна відповідь", async () => {
  const session = {
    questions: [
      { id: "q1", subject: "math", type: "single", correct: "А", correctAnswer: "А" },
      { id: "q2", subject: "math", type: "single", correct: "Б", correctAnswer: "Б" },
    ],
  };
  const r = await scoreWholeTest(session, { q1: "А", q2: "В" });
  assert.strictEqual(r.totalScore, 1);
  assert.strictEqual(r.maxScore, 32); // максимум предмета «математика» задано таблицею, а не сумою питань
});
