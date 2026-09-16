const fs = require("fs");
const path = require("path");
const Subject = require("../models/Subject");

function readJson(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Upsert предметів з data/test_structure.json (день 1 / день 2, обов’язкові / на вибір).
 */
async function seedSubjectsFromStructure() {
  const structurePath = path.join(__dirname, "../data/test_structure.json");
  const structure = readJson(structurePath, {
    block1: ["ukr_language", "math"],
    block2Required: ["history"],
    block2Electives: ["english", "physics", "chemistry", "ukr_literature"],
  });

  const block1 = Array.isArray(structure.block1) ? structure.block1 : [];
  const block2Required = Array.isArray(structure.block2Required)
    ? structure.block2Required
    : [];
  const block2Electives = Array.isArray(structure.block2Electives)
    ? structure.block2Electives
    : [];

  for (const name of block1) {
    await Subject.findOneAndUpdate(
      { name },
      { name, day: 1, isRequired: true },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }

  for (const name of block2Required) {
    await Subject.findOneAndUpdate(
      { name },
      { name, day: 2, isRequired: true },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }

  for (const name of block2Electives) {
    await Subject.findOneAndUpdate(
      { name },
      { name, day: 2, isRequired: false },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }

  console.log("[seed-subjects] Предмети з test_structure.json синхронізовані з MongoDB.");
}

module.exports = { seedSubjectsFromStructure };
