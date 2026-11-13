"use strict";

const ExcelJS = require("exceljs");
const NmtScale = require("../public/review-scale");

const FONT = "Calibri";
const COLORS = {
  title: "FF1F3A5F",
  header: "FF2F5597",
  headerText: "FFFFFFFF",
  zebra: "FFF2F6FC",
  border: "FFD0D7E2",
  muted: "FF6B7280",
  good: "FFC6EFCE",
  goodText: "FF1E6B34",
  bad: "FFFFC7CE",
  badText: "FF9C0006",
  mid: "FFFFEB9C",
  midText: "FF7A5B00",
};

const thin = { style: "thin", color: { argb: COLORS.border } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

function colLetter(n) {
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * Створює аркуш із заголовком, підзаголовком, шапкою, зеброю, фільтром і закріпленою шапкою.
 * columns: [{ header, key, width, align, numFmt }]
 */
function buildSheet(wb, { name, title, subtitle, columns, rows, tabColor }) {
  const ws = wb.addWorksheet(name, {
    properties: { tabColor: { argb: tabColor } },
    views: [{ state: "frozen", ySplit: 3, showGridLines: false }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const last = colLetter(columns.length);

  ws.columns = columns.map((c) => ({ key: c.key, width: c.width }));

  ws.mergeCells(`A1:${last}1`);
  const t = ws.getCell("A1");
  t.value = title;
  t.font = { name: FONT, size: 16, bold: true, color: { argb: COLORS.title } };
  t.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(1).height = 30;

  ws.mergeCells(`A2:${last}2`);
  const st = ws.getCell("A2");
  st.value = subtitle;
  st.font = { name: FONT, size: 10, italic: true, color: { argb: COLORS.muted } };
  st.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(2).height = 18;

  const header = ws.getRow(3);
  header.height = 32;
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { name: FONT, size: 11, bold: true, color: { argb: COLORS.headerText } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.header } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = BORDER;
  });

  rows.forEach((data, idx) => {
    const row = ws.getRow(4 + idx);
    row.height = 20;
    columns.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      const v = data[c.key];
      cell.value = v === undefined ? null : v;
      cell.font = { name: FONT, size: 11 };
      cell.alignment = { vertical: "middle", horizontal: c.align || "left", indent: c.align ? 0 : 1 };
      cell.border = BORDER;
      if (c.numFmt) cell.numFmt = c.numFmt;
      if (idx % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.zebra } };
    });
  });

  if (rows.length) {
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + rows.length, column: columns.length } };
  }
  return ws;
}

/** Кольорова шкала для відсотків / балів: червоний → жовтий → зелений. */
function addColorScale(ws, ref, min, max) {
  ws.addConditionalFormatting({
    ref,
    rules: [
      {
        type: "colorScale",
        cfvo: [{ type: "num", value: min }, { type: "num", value: (min + max) / 2 }, { type: "num", value: max }],
        color: [{ argb: "FFF8CBAD" }, { argb: "FFFFEB9C" }, { argb: "FFC6E0B4" }],
      },
    ],
  });
}

function compareRows(a, b) {
  return (
    String(a.className).localeCompare(String(b.className), "uk", { numeric: true }) ||
    String(a.fullName).localeCompare(String(b.fullName), "uk")
  );
}

/**
 * rows — результат buildAdminRowFromSession; periodLabel(periodId) → назва сесії.
 * Повертає Buffer .xlsx з трьома аркушами: «Учні», «Результати», «Шкала 100–200».
 */
async function buildResultsWorkbook(rows, { periodLabel = () => "", generatedAt = new Date() } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "NMT Platform";
  wb.created = generatedAt;

  const stamp = generatedAt.toLocaleString("uk-UA");
  const subtitle = `Учнів: ${rows.length}  •  сформовано ${stamp}`;
  const byClass = [...rows].sort(compareRows);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

  // ── Аркуш 1: учні та їхні тестові бали ──
  buildSheet(wb, {
    name: "Учні",
    title: "Учні та тестові бали",
    subtitle,
    tabColor: "FF2F5597",
    columns: [
      { header: "№", key: "n", width: 6, align: "center" },
      { header: "ПІБ", key: "fullName", width: 34 },
      { header: "Клас", key: "className", width: 9, align: "center" },
      { header: "Логін", key: "login", width: 16 },
      { header: "Сесія", key: "period", width: 22 },
      { header: "Варіант", key: "variant", width: 9, align: "center" },
      { header: "Предмет за вибором", key: "elective", width: 22 },
      { header: "Українська мова", key: "ukr", width: 14, align: "center" },
      { header: "Математика", key: "math", width: 13, align: "center" },
      { header: "Історія України", key: "history", width: 14, align: "center" },
      { header: "За вибором", key: "electiveScore", width: 13, align: "center" },
    ],
    rows: byClass.map((r, i) => ({
      n: i + 1,
      fullName: r.fullName,
      className: r.className,
      login: r.login,
      period: periodLabel(r.periodId),
      variant: r.variant,
      elective: r.electiveSubject,
      ukr: num(r.ukrScore),
      math: num(r.mathScore),
      history: num(r.historyScore),
      electiveScore: r.electiveSlug ? num(r.electiveScore) : null,
    })),
  });

  // ── Аркуш 2: результати ──
  const ranked = [...rows].sort((a, b) => (Number(b.totalScore) || 0) - (Number(a.totalScore) || 0) || compareRows(a, b));
  const resultsRows = ranked.map((r, i, arr) => {
    // Однакові суми — те саме місце.
    const place = i > 0 && Number(arr[i - 1].totalScore) === Number(r.totalScore) ? null : i + 1;
    return { r, place };
  });
  let lastPlace = 0;
  const resultsData = resultsRows.map(({ r, place }) => {
    if (place !== null) lastPlace = place;
    const max = Number(r.totalMaxScore) || 0;
    const total = Number(r.totalScore) || 0;
    return {
      place: lastPlace,
      fullName: r.fullName,
      className: r.className,
      period: periodLabel(r.periodId),
      total,
      max,
      percent: max > 0 ? total / max : null,
      block1: `${Number(r.block1Score) || 0} / ${Number(r.block1MaxScore) || 0}`,
      block2: `${Number(r.block2Score) || 0} / ${Number(r.block2MaxScore) || 0}`,
      finished: r.finishedAt ? new Date(r.finishedAt) : null,
      status: r.status,
    };
  });
  const resultsWs = buildSheet(wb, {
    name: "Результати",
    title: "Результати тестування",
    subtitle: `${subtitle}  •  відсортовано за сумою балів`,
    tabColor: "FF548235",
    columns: [
      { header: "Місце", key: "place", width: 8, align: "center" },
      { header: "ПІБ", key: "fullName", width: 34 },
      { header: "Клас", key: "className", width: 9, align: "center" },
      { header: "Сесія", key: "period", width: 22 },
      { header: "Сума балів", key: "total", width: 12, align: "center" },
      { header: "Максимум", key: "max", width: 11, align: "center" },
      { header: "Виконання", key: "percent", width: 12, align: "center", numFmt: "0.0%" },
      { header: "Блок 1 (укр + мат)", key: "block1", width: 17, align: "center" },
      { header: "Блок 2 (іст + вибір)", key: "block2", width: 19, align: "center" },
      { header: "Завершено", key: "finished", width: 19, align: "center", numFmt: "dd.mm.yyyy hh:mm" },
      { header: "Статус", key: "status", width: 20, align: "center" },
    ],
    rows: resultsData,
  });
  if (resultsData.length) {
    addColorScale(resultsWs, `G4:G${3 + resultsData.length}`, 0, 1);
    resultsWs.getColumn("total").eachCell((cell, rowNumber) => {
      if (rowNumber >= 4) cell.font = { name: FONT, size: 11, bold: true };
    });
  }

  // ── Аркуш 3: бали за шкалою 100–200 ──
  const scaleOf = (slug, score) => {
    if (!slug) return null;
    const v = NmtScale.convert(slug, score);
    return v == null ? "—" : v;
  };
  const scaleData = byClass.map((r, i) => ({
    n: i + 1,
    fullName: r.fullName,
    className: r.className,
    ukr: scaleOf("ukr_language", r.ukrScore),
    math: scaleOf("math", r.mathScore),
    history: scaleOf("history", r.historyScore),
    elective: r.electiveSubject,
    electiveScale: r.electiveSlug ? scaleOf(r.electiveSlug, r.electiveScore) : null,
  }));
  const scaleWs = buildSheet(wb, {
    name: "Шкала 100–200",
    title: "Бали за шкалою 100–200",
    subtitle: `${subtitle}  •  «—» — тестовий бал нижчий за мінімум шкали (не склав)`,
    tabColor: "FFC55A11",
    columns: [
      { header: "№", key: "n", width: 6, align: "center" },
      { header: "ПІБ", key: "fullName", width: 34 },
      { header: "Клас", key: "className", width: 9, align: "center" },
      { header: "Українська мова", key: "ukr", width: 15, align: "center" },
      { header: "Математика", key: "math", width: 13, align: "center" },
      { header: "Історія України", key: "history", width: 15, align: "center" },
      { header: "Предмет за вибором", key: "elective", width: 22 },
      { header: "Бал за вибором", key: "electiveScale", width: 15, align: "center" },
    ],
    rows: scaleData,
  });
  if (scaleData.length) {
    const end = 3 + scaleData.length;
    ["D", "E", "F", "H"].forEach((col) => {
      addColorScale(scaleWs, `${col}4:${col}${end}`, 100, 200);
      scaleWs.getColumn(col).eachCell((cell, rowNumber) => {
        if (rowNumber < 4) return;
        cell.font = { name: FONT, size: 11, bold: true, color: cell.value === "—" ? { argb: COLORS.badText } : undefined };
      });
    });
  }
  const noteRow = 5 + scaleData.length;
  scaleWs.mergeCells(`A${noteRow}:H${noteRow}`);
  const note = scaleWs.getCell(`A${noteRow}`);
  note.value = `Таблиці переведення: ${NmtScale.SOURCE_URL}`;
  note.font = { name: FONT, size: 10, italic: true, color: { argb: COLORS.muted } };

  return wb.xlsx.writeBuffer();
}

module.exports = { buildResultsWorkbook };
