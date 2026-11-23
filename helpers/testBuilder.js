const fs = require("fs");
const path = require("path");

const dataDir = path.join(__dirname, "../data");
const testStructurePath = path.join(dataDir, "test_structure.json");

const Question = require("../models/Question");
const { normalizeQuestion } = require("./normalizeQuestion");
const { normalizeSubjectSlug } = require("./subjectSlugs");
const { normalizeVariantNumber } = require("./variants");
const { getVariantMode } = require("./variantMode");

/** Одноразове заповнення variant=1 для документів, створених до появи поля variant. */
let variantBackfillPromise = null;
function ensureVariantsBackfilled() {
  if (!variantBackfillPromise) {
    variantBackfillPromise = Question.updateMany(
      { $or: [{ variant: { $exists: false } }, { variant: null }] },
      { $set: { variant: 1 } }
    ).exec();
  }
  return variantBackfillPromise;
}

function readJson(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (error) {
    return fallback;
  }
}

function loadTestStructure() {
  return readJson(testStructurePath, {
    block1: ["ukr_language", "math"],
    block2Required: ["history"],
    block2Electives: ["english", "physics", "chemistry", "ukr_literature"],
  });
}

function normalizeTestVariant(v) {
  return normalizeVariantNumber(v);
}

function isEnglishVariant1ContainerQuestion(question, variant) {
  if (variant !== 1 || !question) return false;
  if (String(question.subject || "").toLowerCase() !== "english") return false;
  const id = String(question.id || "").toLowerCase();
  return id === "english_task3" || id === "english_task4";
}

async function loadSubjectByVariant(subject, block, testVariant) {
  const variant = normalizeTestVariant(testVariant);
  const filter = { subject, block, isActive: true, variant };
  console.log("[testBuilder] SUBJECT:", subject, "VARIANT:", variant);
  console.log("[testBuilder] MONGO FILTER:", JSON.stringify(filter));
  return Question.find(filter)
    .sort({ questionNumber: 1 })
    .lean();
}

/**
 * Block 1 (українська мова + математика) — лише MongoDB.
 */
async function loadBlock1QuestionsFromMongo(testVariant) {
  const variant = normalizeTestVariant(testVariant);
  console.log("[testBuilder] block1 variant:", variant, typeof variant);
  const [ukrRaw, mathRaw] = await Promise.all([
    loadSubjectByVariant("ukr_language", 1, variant),
    loadSubjectByVariant("math", 1, variant),
  ]);

  const ukrQuestions = ukrRaw.map(normalizeQuestion);
  const mathQuestions = mathRaw.map(normalizeQuestion);

  return {
    ukrQuestions,
    mathQuestions,
    combined: [...ukrQuestions, ...mathQuestions],
  };
}

/**
 * Block 2: обов'язкова історія + один обраний предмет (для конкретної сесії) — лише MongoDB.
 */
async function loadBlock2QuestionsFromMongo(electiveSlug, testVariant) {
  const variant = normalizeTestVariant(testVariant);
  console.log("[testBuilder] block2 variant:", variant, typeof variant);
  const [historyRaw, electiveRaw] = await Promise.all([
    loadSubjectByVariant("history", 2, variant),
    loadSubjectByVariant(electiveSlug, 2, variant),
  ]);

  const normalizedHistory = historyRaw.map(normalizeQuestion);
  const normalizedSelected = electiveRaw
    .map(normalizeQuestion)
    .filter((q) => !isEnglishVariant1ContainerQuestion(q, variant));

  return {
    history: normalizedHistory,
    selected: normalizedSelected,
    combined: [...normalizedHistory, ...normalizedSelected],
  };
}

async function buildTestQuestionsForUser({ electiveSubject, testVariant = 1, variantMode = null }) {
  const structure = loadTestStructure();
  const variant = normalizeTestVariant(testVariant);
  const mode = variantMode || (await getVariantMode(variant));

  await ensureVariantsBackfilled();

  /**
   * Однопредметний варіант: беремо питання лише обраного предмета й лише цього ж варіанта.
   * Жодних обов'язкових предметів, елективів користувача чи запасних джерел з інших варіантів/банків.
   */
  if (mode.singleSubjectMode) {
    const slug = mode.singleSubject;
    const raw = await loadSubjectByVariant(slug, mode.block, variant);
    const questions = raw
      .map(normalizeQuestion)
      .filter((q) => {
        if (isEnglishVariant1ContainerQuestion(q, variant)) return false;
        // Контейнери англійської з банку не є завданнями — не показуємо їх і в копіях варіантів.
        if (slug !== "english") return true;
        const id = String(q && q.id || "").toLowerCase();
        return id !== "english_task3" && id !== "english_task4";
      });

    return {
      ok: true,
      singleSubjectMode: true,
      singleSubject: slug,
      singleSubjectBlock: mode.block,
      testVariant: variant,
      structure,
      selectedSubjects: {
        block1: mode.block === 1 ? [slug] : [],
        block2Required: [],
        block2Elective: mode.block === 2 ? slug : null,
      },
      blockStats: {
        block1: mode.block === 1 ? questions.length : 0,
        block2: mode.block === 2 ? questions.length : 0,
      },
      block1UkrCount: slug === "ukr_language" ? questions.length : 0,
      block1MathCount: slug === "math" ? questions.length : 0,
      block2HistoryCount: slug === "history" ? questions.length : 0,
      block2SelectedCount: mode.block === 2 ? questions.length : 0,
      testQuestions: questions,
    };
  }

  const allowedElectives = Array.isArray(structure.block2Electives) ? structure.block2Electives : [];
  const electiveSlug = normalizeSubjectSlug(electiveSubject);

  if (!electiveSlug || !allowedElectives.includes(electiveSlug)) {
    return {
      ok: false,
      singleSubjectMode: false,
      message:
        "Необхідно обрати коректний предмет на вибір: Англійська мова, Фізика, Хімія, Українська література або Географія.",
      testQuestions: [],
      structure,
      testVariant: variant,
      block1UkrCount: 0,
      block1MathCount: 0,
      block2HistoryCount: 0,
      block2SelectedCount: 0,
    };
  }

  const block1Subjects = Array.isArray(structure.block1) ? structure.block1 : [];
  const block2RequiredSubjects = Array.isArray(structure.block2Required) ? structure.block2Required : [];

  const { combined: block1Questions, ukrQuestions, mathQuestions } = await loadBlock1QuestionsFromMongo(
    variant
  );

  const {
    combined: block2Questions,
    history: normalizedHistory,
    selected: normalizedSelected,
  } = await loadBlock2QuestionsFromMongo(electiveSlug, variant);

  console.log("Block2 created:", {
    history: normalizedHistory.length,
    selected: normalizedSelected.length,
    subject: electiveSlug,
  });

  return {
    ok: true,
    singleSubjectMode: false,
    testVariant: variant,
    structure,
    selectedSubjects: {
      block1: block1Subjects,
      block2Required: block2RequiredSubjects,
      block2Elective: electiveSlug,
    },
    blockStats: {
      block1: block1Questions.length,
      block2: block2Questions.length,
    },
    block1UkrCount: ukrQuestions.length,
    block1MathCount: mathQuestions.length,
    block2HistoryCount: normalizedHistory.length,
    block2SelectedCount: normalizedSelected.length,
    testQuestions: [...block1Questions, ...block2Questions],
  };
}

module.exports = {
  buildTestQuestionsForUser,
  loadTestStructure,
  normalizeTestVariant,
  getVariantMode,
};
