const SUBJECT_SLUG_TO_DISPLAY = {
  ukr_language: "Українська мова",
  math: "Математика",
  history: "Історія України",
  english: "Англійська мова",
  ukr_literature: "Українська література",
  chemistry: "Хімія",
  physics: "Фізика",
  geography: "Географія",
  biology: "Біологія",
};

const SUBJECT_DISPLAY_TO_SLUG = Object.fromEntries(
  Object.entries(SUBJECT_SLUG_TO_DISPLAY).map(([slug, display]) => [display, slug])
);

function normalizeSubjectSlug(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";

  if (SUBJECT_SLUG_TO_DISPLAY[raw]) return raw;

  if (SUBJECT_DISPLAY_TO_SLUG[raw]) return SUBJECT_DISPLAY_TO_SLUG[raw];

  const lowered = raw.toLowerCase();
  if (SUBJECT_SLUG_TO_DISPLAY[lowered]) return lowered;

  return lowered.replace(/\s+/g, "_");
}

function subjectSlugToDisplay(slug) {
  const normalized = normalizeSubjectSlug(slug);
  return SUBJECT_SLUG_TO_DISPLAY[normalized] || String(slug || "");
}

module.exports = {
  SUBJECT_SLUG_TO_DISPLAY,
  SUBJECT_DISPLAY_TO_SLUG,
  normalizeSubjectSlug,
  subjectSlugToDisplay,
};
