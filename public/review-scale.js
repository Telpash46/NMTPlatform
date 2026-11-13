/* Таблиці переведення тестових балів НМТ-2026 у шкалу 100–200.
   Джерело: https://osvita.ua/consultations/bachelor/86490/ */
(function () {
  const SOURCE_URL = "https://osvita.ua/consultations/bachelor/86490/";

  // from — перший тестовий бал, який дає 100; values — бали за шкалою 100–200 поспіль.
  const DEFS = {
    ukr_language: {
      title: "Українська мова",
      from: 8,
      values: [
        100, 105, 110, 120, 125, 130, 134, 136, 138, 140, 142, 143, 144, 145, 146, 148, 149, 150, 152,
        154, 156, 157, 159, 160, 162, 163, 165, 167, 170, 172, 175, 177, 180, 183, 186, 191, 195, 200,
      ],
    },
    math: {
      title: "Математика",
      from: 5,
      values: [
        100, 108, 115, 123, 131, 134, 137, 140, 143, 145, 147, 148, 149, 150, 151, 152, 155, 159, 163,
        167, 170, 173, 176, 180, 184, 189, 194, 200,
      ],
    },
    history: {
      title: "Історія України",
      from: 9,
      values: [
        100, 105, 110, 115, 120, 125, 130, 132, 134, 136, 138, 140, 141, 142, 143, 144, 145, 146, 147,
        148, 149, 150, 151, 152, 154, 156, 158, 160, 163, 166, 168, 169, 170, 172, 173, 175, 177, 179,
        181, 183, 185, 188, 191, 194, 197, 200,
      ],
    },
    foreign: {
      title: "Іноземна мова",
      from: 5,
      values: [
        100, 109, 118, 125, 131, 134, 137, 140, 143, 145, 147, 148, 149, 150, 151, 152, 153, 155, 157,
        159, 162, 166, 169, 173, 179, 185, 191, 200,
      ],
    },
    biology: {
      title: "Біологія",
      from: 7,
      values: [
        100, 107, 114, 119, 124, 128, 131, 134, 136, 138, 140, 142, 144, 145, 146, 147, 148, 149, 150,
        151, 152, 154, 156, 158, 160, 162, 164, 166, 168, 170, 172, 175, 177, 179, 182, 185, 188, 192,
        196, 200,
      ],
    },
    physics: {
      title: "Фізика",
      from: 5,
      values: [
        100, 109, 118, 125, 131, 134, 137, 140, 143, 145, 147, 148, 149, 150, 151, 152, 156, 160, 164,
        166, 169, 173, 176, 179, 184, 189, 194, 200,
      ],
    },
    chemistry: {
      title: "Хімія",
      from: 5,
      values: [
        100, 109, 118, 125, 131, 134, 137, 140, 143, 145, 147, 148, 149, 150, 151, 152, 156, 160, 164,
        166, 169, 173, 176, 179, 184, 189, 194, 200,
      ],
    },
    geography: {
      title: "Географія",
      from: 7,
      values: [
        100, 107, 114, 119, 124, 128, 131, 134, 136, 138, 140, 142, 144, 145, 146, 147, 148, 149, 150,
        151, 152, 154, 156, 158, 160, 162, 164, 166, 168, 170, 172, 175, 177, 179, 182, 185, 188, 192,
        196, 200,
      ],
    },
    ukr_literature: {
      title: "Українська література",
      from: 7,
      values: [
        100, 105, 110, 115, 120, 125, 131, 134, 136, 138, 140, 142, 143, 144, 145, 146, 148, 149, 150,
        152, 154, 156, 157, 159, 160, 162, 163, 165, 167, 170, 172, 175, 177, 180, 183, 186, 191, 195,
        200,
      ],
    },
  };

  // Німецька, французька та іспанська в НМТ перевіряються тією самою таблицею, що й англійська.
  const ALIASES = { english: "foreign", german: "foreign", french: "foreign", spanish: "foreign" };

  const SCALES = {};
  Object.keys(DEFS).forEach((slug) => {
    const def = DEFS[slug];
    SCALES[slug] = {
      title: def.title,
      min: def.from,
      rows: def.values.map((value, i) => [def.from + i, value]),
    };
  });

  function normalizeSlug(slug) {
    const s = String(slug || "").trim().toLowerCase();
    return ALIASES[s] || s;
  }

  function rowsFor(slug) {
    const scale = SCALES[normalizeSlug(slug)];
    return scale ? scale.rows : null;
  }

  function minFor(slug) {
    const scale = SCALES[normalizeSlug(slug)];
    return scale ? scale.min : null;
  }

  function titleFor(slug) {
    const scale = SCALES[normalizeSlug(slug)];
    return scale ? scale.title : "";
  }

  /** Тестовий бал → бал за шкалою 100–200; null, якщо бал нижчий за мінімум. */
  function convert(slug, testScore) {
    const scale = SCALES[normalizeSlug(slug)];
    if (!scale) return null;
    const score = Number(testScore);
    if (!Number.isFinite(score)) return null;
    let result = null;
    for (const [test, value] of scale.rows) {
      if (score >= test) result = value;
      else break;
    }
    return result;
  }

  const api = { SOURCE_URL, normalizeSlug, rowsFor, minFor, titleFor, convert };
  if (typeof window !== "undefined") window.NmtScale = api;
  // Той самий файл використовується на сервері (експорт в Excel).
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
