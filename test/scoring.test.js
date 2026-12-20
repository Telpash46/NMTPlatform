const test = require("node:test");
const assert = require("node:assert");
const { scoreWholeTest, scoreQuestion } = require("../services/scoringService");

const pts = (q, a) => {
  const r = scoreQuestion(q, a);
  return [r.points, r.maxPoints, r.fullyCorrect];
};

// ---- single ----
test("single: правильна відповідь — 1 бал", () => {
  assert.deepStrictEqual(pts({ subject: "ukr_language", type: "single", correct: "А" }, "А"), [1, 1, true]);
});
test("single: пробіли по краях ігноруються, регістр — ні", () => {
  const q = { subject: "ukr_language", type: "single", correct: "Б" };
  assert.deepStrictEqual(pts(q, " Б "), [1, 1, true]);
  assert.deepStrictEqual(pts(q, "б"), [0, 1, false]);
});
test("single: хибна й порожня відповіді — 0", () => {
  const q = { subject: "ukr_language", type: "single", correct: "А" };
  assert.deepStrictEqual(pts(q, "В"), [0, 1, false]);
  assert.deepStrictEqual(pts(q, ""), [0, 1, false]);
  assert.deepStrictEqual(pts(q, undefined), [0, 1, false]);
});
test("single: вага питання береться з maxPoints", () => {
  assert.deepStrictEqual(pts({ subject: "math", type: "single", correct: "Г", maxPoints: 2 }, "Г"), [2, 2, true]);
});
test("single: тип single_choice — той самий, що single", () => {
  assert.deepStrictEqual(pts({ subject: "math", type: "single_choice", correct: "А" }, "А"), [1, 1, true]);
});

// ---- open ----
test("open: числова відповідь збігається", () => {
  assert.deepStrictEqual(pts({ subject: "math", type: "open", correct: "12" }, "12"), [1, 1, true]);
});
test("open: хибна відповідь — 0", () => {
  assert.deepStrictEqual(pts({ subject: "math", type: "open", correct: "12" }, "13"), [0, 1, false]);
});
test("open: порожня відповідь — 0", () => {
  assert.deepStrictEqual(pts({ subject: "math", type: "open", correct: "12" }, "  "), [0, 1, false]);
});

// ---- matching ----
const matching = { subject: "ukr_language", type: "matching", correct: { 1: "A", 2: "B", 3: "C", 4: "D" } };
test("matching: усі пари правильні — 4 з 4", () => {
  assert.deepStrictEqual(pts(matching, { 1: "A", 2: "B", 3: "C", 4: "D" }), [4, 4, true]);
});
test("matching: часткові бали за кожну пару", () => {
  assert.deepStrictEqual(pts(matching, { 1: "A", 2: "C", 3: "C", 4: "A" }), [2, 4, false]);
});
test("matching: еталон-рядок розбирається у пари", () => {
  const q = { subject: "ukr_language", type: "matching", correct: "ABCD" };
  assert.deepStrictEqual(pts(q, { 1: "A", 2: "B", 3: "C", 4: "D" }), [4, 4, true]);
});
test("matching: порожня й не-об'єктна відповідь — 0", () => {
  assert.strictEqual(scoreQuestion(matching, {}).points, 0);
  assert.strictEqual(scoreQuestion(matching, "ABCD").points, 0);
});

// ---- multi_select ----
const multi = { subject: "ukr_language", type: "multi_select", correct: ["А", "Б", "Г"] };
test("multi_select: усі правильні — повний бал", () => {
  assert.deepStrictEqual(pts(multi, ["А", "Б", "Г"]), [3, 3, true]);
});
test("multi_select: часткові бали й без подвійного рахунку", () => {
  assert.strictEqual(scoreQuestion(multi, ["А", "А", "В"]).points, 1);
});
test("multi_select: не масив — 0", () => {
  assert.strictEqual(scoreQuestion(multi, "А").points, 0);
});

// ---- sequence ----
const seq = { subject: "history", type: "sequence", correct: ["1", "2", "3"] };
test("sequence: правильний порядок — 3", () => {
  assert.deepStrictEqual(pts(seq, ["1", "2", "3"]), [3, 3, true]);
});
test("sequence: правильні перший і останній — 2", () => {
  assert.strictEqual(scoreQuestion(seq, ["1", "3", "3"]).points, 2);
});
test("sequence: правильний лише один крайній — 1", () => {
  assert.strictEqual(scoreQuestion(seq, ["1", "3", "2"]).points, 1);
});
test("sequence: хибна довжина — 0", () => {
  assert.strictEqual(scoreQuestion(seq, ["1", "2"]).points, 0);
});

// ---- cloze / structured_open ----
test("cloze_matching: пари за ключами", () => {
  const q = { subject: "ukr_language", type: "cloze_matching", correct: { 1: "A", 2: "B" } };
  assert.deepStrictEqual(pts(q, { 1: "A", 2: "B" }), [2, 2, true]);
  assert.strictEqual(scoreQuestion(q, { 1: "A", 2: "C" }).points, 1);
});
test("structured_open: рахує правильні поля", () => {
  const q = { subject: "math", type: "structured_open", correct: { 1: "2", 2: "5", 3: "7" } };
  assert.strictEqual(scoreQuestion(q, { 1: "2", 2: "0", 3: "7" }).points, 2);
});

// ---- scoreWholeTest ----
test("scoreWholeTest: одна правильна й одна хибна відповідь", async () => {
  const session = {
    questions: [
      { id: "q1", subject: "math", type: "single", correct: "А" },
      { id: "q2", subject: "math", type: "single", correct: "Б" },
    ],
  };
  const r = await scoreWholeTest(session, { q1: "А", q2: "В" });
  assert.strictEqual(r.totalScore, 1);
  assert.strictEqual(r.maxScore, 32); // максимум предмета «математика» задано таблицею, а не сумою питань
});
test("scoreWholeTest: порожня сесія не падає", async () => {
  const r = await scoreWholeTest({ questions: [] }, {});
  assert.strictEqual(r.totalScore, 0);
});
test("scoreWholeTest: бали не перевищують максимум предмета", async () => {
  const questions = Array.from({ length: 40 }, (_, i) => ({ id: `q${i}`, subject: "math", type: "single", correct: "А" }));
  const answers = Object.fromEntries(questions.map((q) => [q.id, "А"]));
  const r = await scoreWholeTest({ questions }, answers);
  assert.ok(r.totalScore <= r.maxScore);
});
