const Question = require("../models/Question");

function normalizeVariant(v) {
  return Number(v) === 2 ? 2 : 1;
}

async function getDebugQuestions(req, res) {
  try {
    const subject = String(req.query.subject || "").trim();
    const variant = normalizeVariant(req.query.variant);
    const block = req.query.block != null ? Number(req.query.block) : undefined;

    const filter = { variant };
    if (subject) filter.subject = subject;
    if (block === 1 || block === 2) filter.block = block;

    const docs = await Question.find(filter)
      .sort({ subject: 1, block: 1, questionNumber: 1 })
      .lean();
    return res.json({
      success: true,
      filter,
      count: docs.length,
      questions: docs,
    });
  } catch (err) {
    console.error("[debug/getQuestions]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
}

async function getDebugBlock1(req, res) {
  try {
    const variant = normalizeVariant(req.query.variant);
    const docs = await Question.find({
      block: 1,
      variant,
      subject: { $in: ["ukr_language", "math"] },
    })
      .sort({ subject: 1, questionNumber: 1 })
      .lean();
    return res.json({
      success: true,
      variant,
      count: docs.length,
      questions: docs,
    });
  } catch (err) {
    console.error("[debug/getBlock1]", err);
    return res.status(500).json({ success: false, message: "Помилка сервера" });
  }
}

module.exports = {
  getDebugQuestions,
  getDebugBlock1,
};
