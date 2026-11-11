/**
 * PDF з картками учнів для друку: логін, пароль, адреса сайту, вказівки.
 * Шрифт Roboto (кирилиця) — як у scripts/generateAnswerKeyPdfs.js.
 */

const pdfMake = require("pdfmake");
const vfsFonts = require("pdfmake/build/vfs_fonts");
const virtualfs = require("pdfmake/js/virtual-fs").default;

let fontsReady = false;

function vfsMap(mod) {
  if (!mod || typeof mod !== "object") return {};
  if (mod.pdfMake && mod.pdfMake.vfs) return mod.pdfMake.vfs;
  if (mod.vfs && typeof mod.vfs === "object") return mod.vfs;
  if (mod.default) return vfsMap(mod.default);
  return mod;
}

function ensureFonts() {
  if (fontsReady) return;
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

function cardNode(student, siteUrl) {
  const name = cleanText(student.fullName, "—");
  const className = cleanText(student.className, "—");
  const login = cleanText(student.login, "—");
  const password = cleanText(student.password, "—");
  return {
    stack: [
      {
        table: {
          widths: ["*"],
          body: [
            [
              {
                text: "Пробний НМТ",
                color: "#ffffff",
                bold: true,
                alignment: "center",
                fontSize: 12,
                margin: [0, 2, 0, 0],
              },
            ],
            [
              {
                text: "Харківський ліцей №46",
                color: "#d6e4f5",
                alignment: "center",
                fontSize: 8,
                margin: [0, 0, 0, 2],
              },
            ],
          ],
        },
        layout: {
          fillColor: () => "#1d4e89",
          hLineWidth: () => 0,
          vLineWidth: () => 0,
          paddingLeft: () => 6,
          paddingRight: () => 6,
          paddingTop: () => 1,
          paddingBottom: () => 1,
        },
        margin: [0, 0, 0, 8],
      },
      { text: name, bold: true, fontSize: 12, alignment: "center" },
      {
        text: `Клас: ${className}`,
        fontSize: 10,
        alignment: "center",
        color: "#344054",
        margin: [0, 1, 0, 8],
      },
      { text: "Адреса сайту", fontSize: 8, color: "#667085" },
      { text: siteUrl || "—", bold: true, fontSize: 10, margin: [0, 0, 0, 6] },
      {
        columns: [
          {
            width: "*",
            stack: [
              { text: "Логін", fontSize: 8, color: "#667085" },
              { text: login, bold: true, fontSize: 13 },
            ],
          },
          {
            width: "*",
            stack: [
              { text: "Пароль", fontSize: 8, color: "#667085" },
              { text: password, bold: true, fontSize: 13 },
            ],
          },
        ],
        columnGap: 8,
        margin: [0, 0, 0, 8],
      },
      { text: "Вказівки", fontSize: 8, color: "#667085", margin: [0, 0, 0, 2] },
      {
        text: [
          "1. Відкрийте адресу сайту в браузері.\n",
          "2. Введіть логін і пароль та натисніть «Увійти».\n",
          "3. Дочекайтеся вказівок інструктора.\n",
          "4. Не повідомляйте логін і пароль іншим.",
        ],
        fontSize: 9,
        color: "#1d2939",
        lineHeight: 1.2,
      },
    ],
    fillColor: "#ffffff",
  };
}

const emptyCell = { text: "", border: [false, false, false, false] };

function buildDoc(students, siteUrl) {
  const body = [];
  for (let i = 0; i < students.length; i += 2) {
    const left = cardNode(students[i], siteUrl);
    const right = students[i + 1] ? cardNode(students[i + 1], siteUrl) : emptyCell;
    body.push([left, right]);
  }
  return {
    info: {
      title: "Картки учнів — пробний НМТ",
      author: "Харківський ліцей №46",
    },
    pageSize: "A4",
    pageMargins: [16, 28, 16, 24],
    defaultStyle: { font: "Roboto", fontSize: 10 },
    header: {
      text: "Картки для друку · розріжте по пунктирних лініях",
      font: "Roboto",
      alignment: "center",
      fontSize: 8,
      color: "#667085",
      margin: [16, 10, 16, 0],
    },
    footer: (currentPage, pageCount) => ({
      text: `${currentPage} / ${pageCount}`,
      font: "Roboto",
      alignment: "center",
      fontSize: 8,
      color: "#98a2b3",
      margin: [0, 4, 0, 0],
    }),
    content: [
      {
        table: {
          widths: ["*", "*"],
          dontBreakRows: true,
          body,
        },
        layout: {
          hLineWidth: () => 0.8,
          vLineWidth: () => 0.8,
          hLineColor: () => "#98a2b3",
          vLineColor: () => "#98a2b3",
          hLineStyle: () => ({ dash: { length: 3, space: 2 } }),
          vLineStyle: () => ({ dash: { length: 3, space: 2 } }),
          paddingLeft: () => 8,
          paddingRight: () => 8,
          paddingTop: () => 8,
          paddingBottom: () => 8,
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
