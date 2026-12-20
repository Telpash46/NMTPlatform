/**
 * PDF з картками учнів для друку: логін, пароль, адреса сайту, коротка вказівка.
 * Макет чорно-білий (без заливок), сітка 3 картки в ряд — максимум на аркуші A4.
 * Шрифт Roboto (кирилиця) — як у scripts/generateAnswerKeyPdfs.js.
 */

// PDF-бібліотеку завантажуємо ліниво: якщо з транзитивними залежностями
// pdfmake виникне проблема, не має падати весь сервер (усі роути), а лише генерація карток.
let pdfMake = null;
let vfsFonts = null;
let virtualfs = null;
let fontsReady = false;

function loadPdfMake() {
  if (pdfMake) return;
  pdfMake = require("pdfmake");
  vfsFonts = require("pdfmake/build/vfs_fonts");
  const virtualFsModule = require("pdfmake/js/virtual-fs");
  virtualfs = virtualFsModule && virtualFsModule.default ? virtualFsModule.default : virtualFsModule;
}

function vfsMap(mod) {
  if (!mod || typeof mod !== "object") return {};
  if (mod.pdfMake && mod.pdfMake.vfs) return mod.pdfMake.vfs;
  if (mod.vfs && typeof mod.vfs === "object") return mod.vfs;
  if (mod.default) return vfsMap(mod.default);
  return mod;
}

function ensureFonts() {
  if (fontsReady) return;
  loadPdfMake();
  const vfs = vfsMap(vfsFonts);
  for (const name of Object.keys(vfs)) {
    const value = vfs[name];
    if (typeof value !== "string") continue;
    virtualfs.writeFileSync(name, Buffer.from(value, "base64"));
  }
  const fonts = {
    Roboto: {
      normal: "Roboto-Regular.ttf",
      bold: "Roboto-Medium.ttf",
      italics: "Roboto-Italic.ttf",
      bolditalics: "Roboto-MediumItalic.ttf",
    },
  };
  if (typeof pdfMake.setFonts === "function") pdfMake.setFonts(fonts);
  else pdfMake.addFonts(fonts);
  fontsReady = true;
}

function cleanText(value, fallback) {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return text || fallback;
}

/** «student2 —» → «student2», якщо друга частина імені — це заглушка. */
function displayName(fullName) {
  const parts = String(fullName || "")
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part && part !== "—" && part !== "-" && part !== "–");
  return parts.join(" ") || "—";
}

function centered(text, extra) {
  return Object.assign({ text, alignment: "center" }, extra);
}

function cardNode(student, siteUrl) {
  const name = displayName(student.fullName);
  const className = cleanText(student.className, "—");
  const login = cleanText(student.login, "—");
  const password = cleanText(student.password, "—");
  const site = siteUrl || "—";

  return {
    table: {
      widths: ["*"],
      body: [
        [
          {
            stack: [
              centered("Пробний НМТ · Харківський ліцей №46", {
                fontSize: 6.5,
                color: "#444444",
              }),
              centered(name, {
                bold: true,
                fontSize: 10.5,
                color: "#000000",
                margin: [0, 2, 0, 0],
              }),
              centered(`Клас: ${className}`, {
                fontSize: 7.5,
                color: "#444444",
                margin: [0, 1, 0, 3],
              }),
              {
                margin: [4, 0, 4, 0],
                table: {
                  widths: ["*", "*"],
                  body: [
                    [
                      {
                        stack: [
                          centered("Логін", { fontSize: 6, color: "#555555" }),
                          centered(login, {
                            bold: true,
                            fontSize: 11,
                            color: "#000000",
                            margin: [0, 1, 0, 0],
                          }),
                        ],
                      },
                      {
                        stack: [
                          centered("Пароль", { fontSize: 6, color: "#555555" }),
                          centered(password, {
                            bold: true,
                            fontSize: 11,
                            color: "#000000",
                            margin: [0, 1, 0, 0],
                          }),
                        ],
                      },
                    ],
                  ],
                },
                layout: {
                  hLineWidth: () => 0.7,
                  vLineWidth: () => 0.7,
                  hLineColor: () => "#000000",
                  vLineColor: () => "#000000",
                  paddingLeft: () => 2,
                  paddingRight: () => 2,
                  paddingTop: () => 2,
                  paddingBottom: () => 2,
                },
              },
              centered(site, {
                bold: true,
                fontSize: 7.5,
                color: "#000000",
                margin: [0, 3, 0, 1],
              }),
              centered(
                "Увійдіть на сайті за логіном і паролем, дочекайтеся інструктора. Картку нікому не показуйте.",
                { fontSize: 6, color: "#555555", lineHeight: 1.2 }
              ),
              centered(
                "Збережіть картку й після іспиту: розбір помилок буде за цим самим посиланням, з тим самим логіном і паролем.",
                { bold: true, fontSize: 6, color: "#000000", lineHeight: 1.2, margin: [0, 2, 0, 0] }
              ),
            ],
            margin: [6, 5, 6, 5],
          },
        ],
      ],
    },
    layout: {
      hLineWidth: () => 0.8,
      vLineWidth: () => 0.8,
      hLineColor: () => "#000000",
      vLineColor: () => "#000000",
      hLineStyle: () => ({ dash: { length: 5, space: 3 } }),
      vLineStyle: () => ({ dash: { length: 5, space: 3 } }),
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
  };
}

const emptyCell = { text: "", border: [false, false, false, false] };

function buildDoc(students, siteUrl) {
  const body = [];
  for (let i = 0; i < students.length; i += 2) {
    const left = cardNode(students[i], siteUrl);
    const right = students[i + 1] ? cardNode(students[i + 1], siteUrl) : { ...emptyCell };
    body.push([left, { text: "", border: [false, false, false, false] }, right]);
  }
  return {
    info: {
      title: "Картки учнів — пробний НМТ",
      author: "Харківський ліцей №46",
    },
    pageSize: "A4",
    pageMargins: [18, 30, 18, 26],
    defaultStyle: { font: "Roboto", fontSize: 10 },
    header: {
      text: "Картки для друку · розріжте по рамці",
      font: "Roboto",
      alignment: "center",
      fontSize: 8,
      color: "#667085",
      margin: [18, 12, 18, 0],
    },
    footer: (currentPage, pageCount) => ({
      text: `${currentPage} / ${pageCount}`,
      font: "Roboto",
      alignment: "center",
      fontSize: 8,
      color: "#98a2b3",
      margin: [0, 6, 0, 0],
    }),
    content: [
      {
        table: {
          widths: ["*", 14, "*"],
          dontBreakRows: true,
          body,
        },
        layout: {
          hLineWidth: () => 0,
          vLineWidth: () => 0,
          paddingLeft: () => 0,
          paddingRight: () => 0,
          paddingTop: () => 6,
          paddingBottom: () => 6,
        },
      },
    ],
  };
}

function resolveSiteUrl(req, raw) {
  const given = String(raw || "").trim();
  if (/^https?:\/\/\S{3,200}$/i.test(given)) return given.replace(/\/+$/, "");
  const proto = String((req.headers && req.headers["x-forwarded-proto"]) || req.protocol || "https")
    .split(",")[0]
    .trim();
  const host = typeof req.get === "function" ? req.get("host") : "";
  return host ? `${proto}://${host}` : "";
}

async function buildStudentCardsPdf(students, siteUrl) {
  ensureFonts();
  const pdf = pdfMake.createPdf(buildDoc(students, siteUrl));
  const buffer = await pdf.getBuffer();
  return Buffer.from(buffer);
}

module.exports = { buildStudentCardsPdf, resolveSiteUrl };
