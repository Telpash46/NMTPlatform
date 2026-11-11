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
              centered("Пробний НМТ", {
                color: "#ffffff",
                bold: true,
                fontSize: 13,
                margin: [10, 11, 10, 11],
              }),
            ],
            fillColor: "#1d4e89",
          },
        ],
        [
          {
            stack: [
              centered("Харківський ліцей №46", {
                bold: true,
                fontSize: 11,
                color: "#1d4e89",
                margin: [12, 10, 12, 0],
              }),
              centered(name, {
                bold: true,
                fontSize: 14,
                color: "#12263f",
                margin: [12, 4, 12, 0],
              }),
              centered(`Клас: ${className}`, {
                fontSize: 11,
                color: "#3e5168",
                margin: [12, 3, 12, 10],
              }),
            ],
            fillColor: "#f4f7fb",
          },
        ],
        [
          {
            margin: [12, 10, 12, 0],
            table: {
              widths: ["*", 8, "*"],
              body: [
                [
                  {
                    stack: [
                      centered("Логін", { fontSize: 8, color: "#667085" }),
                      centered(login, {
                        bold: true,
                        fontSize: 12,
                        color: "#12263f",
                        margin: [0, 3, 0, 0],
                      }),
                    ],
                    fillColor: "#e8eef6",
                  },
                  { text: "", fillColor: "#ffffff" },
                  {
                    stack: [
                      centered("Пароль", { fontSize: 8, color: "#667085" }),
                      centered(password, {
                        bold: true,
                        fontSize: 12,
                        color: "#12263f",
                        margin: [0, 3, 0, 0],
                      }),
                    ],
                    fillColor: "#e8eef6",
                  },
                ],
              ],
            },
            layout: {
              hLineWidth: () => 0,
              vLineWidth: () => 0,
              paddingLeft: () => 4,
              paddingRight: () => 4,
              paddingTop: () => 7,
              paddingBottom: () => 7,
              fillColor: (row, node, col) => (col === 1 ? "#ffffff" : "#e8eef6"),
            },
          },
        ],
        [
          {
            stack: [
              centered("Адреса сайту", {
                fontSize: 8,
                color: "#667085",
                margin: [12, 8, 12, 0],
              }),
              centered(site, {
                bold: true,
                fontSize: 10,
                color: "#1d4e89",
                margin: [12, 2, 12, 4],
              }),
            ],
          },
        ],
        [
          {
            stack: [
              { text: "Вказівки", fontSize: 8, color: "#667085", margin: [12, 2, 12, 3] },
              {
                text: "1. Відкрийте адресу сайту в браузері.\n2. Введіть логін і пароль та натисніть «Увійти».\n3. Дочекайтеся вказівок інструктора.\n4. Не повідомляйте логін і пароль іншим.",
                fontSize: 8.5,
                color: "#1d2939",
                lineHeight: 1.25,
                margin: [12, 0, 12, 11],
              },
            ],
          },
        ],
      ],
    },
    layout: {
      hLineWidth: (i, node) => (i === 0 || i === node.table.body.length ? 1.25 : 0),
      vLineWidth: () => 1.25,
      hLineColor: () => "#1d4e89",
      vLineColor: () => "#1d4e89",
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
