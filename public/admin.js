// ===== Роль і права поточного адміністратора =====
// Права перевіряє сервер (cookie сесії); тут вони лише ховають недоступні розділи та зайві запити.
const adminIdentity = { user: null, roles: [] };
try {
  const stored = JSON.parse(localStorage.getItem("adminUser") || "null");
  if (stored && typeof stored === "object") adminIdentity.user = stored;
} catch (_) {}

/** Доки права невідомі (старий вхід без них) — нічого не ховаємо: сервер усе одно вирішить сам. */
function hasPerm(...perms) {
  const have = adminIdentity.user && adminIdentity.user.permissions;
  if (!Array.isArray(have)) return true;
  return perms.some((p) => have.includes(p));
}

const SECTION_PERMS = {
  "exam-gate": ["exam"],
  "test-builder": ["tests"],
  sessions: ["sessions.view"],
  timer: ["sessions"],
  import: ["students"],
  students: ["students"],
  results: ["results.view"],
  computers: ["computers"],
  admins: ["admins"],
  tools: ["periods", "results.manage"],
};

function canOpenSection(name) {
  const perms = SECTION_PERMS[name];
  return !perms || hasPerm(...perms);
}

let adminLoginRedirecting = false;
function goToAdminLogin() {
  if (adminLoginRedirecting) return;
  adminLoginRedirecting = true;
  try {
    localStorage.removeItem("adminUser");
  } catch (_) {}
  window.location.href = "/";
}

// Усі запити до /admin/*: 401 — сесія завершилась, повертаємо на вхід; заборонений роллю GET
// запам'ятовуємо, щоб фонові оновлення не смикали сервер даремно.
const nativeFetch = window.fetch.bind(window);
const deniedAdminGets = new Set();
window.fetch = async function (input, init) {
  let path = "";
  try {
    const u = new URL(typeof input === "string" ? input : input.url, window.location.href);
    if (u.origin === window.location.origin) path = u.pathname;
  } catch (_) {}
  if (!path.startsWith("/admin/")) return nativeFetch(input, init);
  const isGet = String((init && init.method) || "GET").toUpperCase() === "GET";
  if (isGet && deniedAdminGets.has(path)) {
    return new Response(JSON.stringify({ success: false, code: "forbidden", message: "Ваша роль не має доступу до цієї дії" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }
  const res = await nativeFetch(input, init);
  if (res.status === 401) goToAdminLogin();
  else if (res.status === 403 && isGet) deniedAdminGets.add(path);
  return res;
};

function applyPermissions() {
  document.querySelectorAll(".sidebar-nav-btn").forEach((b) => {
    b.classList.toggle("perm-hidden", !canOpenSection(b.dataset.section));
  });
  document.querySelectorAll("[data-perm]").forEach((el) => {
    el.classList.toggle("perm-hidden", !hasPerm(...el.dataset.perm.split(/\s+/).filter(Boolean)));
  });
  syncExamConfigAccess();
  const active = document.querySelector(".section-page.active");
  if (active && !canOpenSection(active.id.replace(/^section-/, ""))) showSection("overview");
}

/** Актуальні роль і права з сервера (роль могли змінити після входу). */
async function refreshAdminIdentity() {
  try {
    const res = await nativeFetch("/auth/me", { cache: "no-store" });
    if (res.status === 401) return goToAdminLogin();
    const data = await res.json();
    if (!res.ok || !data.success || !data.user) return;
    adminIdentity.user = { ...(adminIdentity.user || {}), ...data.user };
    adminIdentity.roles = Array.isArray(data.roles) ? data.roles : [];
    try {
      localStorage.setItem("adminUser", JSON.stringify(adminIdentity.user));
    } catch (_) {}
    deniedAdminGets.clear();
    applyPermissions();
    renderAdminRoleControls();
    renderAdminAccounts();
  } catch (e) {
    console.error("Роль адміністратора:", e);
  }
}

const statusText = document.getElementById("statusText");
const resultsBody = document.getElementById("resultsBody");
const importFile = document.getElementById("importFile");
const importSubmitBtn = document.getElementById("importSubmitBtn");
const importStatus = document.getElementById("importStatus");
const importPreviewWrap = document.getElementById("importPreviewWrap");
const importResultWrap = document.getElementById("importResultWrap");
const importResultBody = document.getElementById("importResultBody");
const exportXlsxBtn = document.getElementById("exportXlsxBtn");
const exportImportedAccountsXlsxBtn = document.getElementById("exportImportedAccountsXlsxBtn");
const studentsStatus = document.getElementById("studentsStatus");
const studentsBody = document.getElementById("studentsBody");
const exportAllAccountsXlsxBtn = document.getElementById("exportAllAccountsXlsxBtn");
const exportStudentCardsPdfBtn = document.getElementById("exportStudentCardsPdfBtn");
const resultsViewNewBtn = document.getElementById("resultsViewNewBtn");
const resultsViewOldBtn = document.getElementById("resultsViewOldBtn");
const resultsSummary = document.getElementById("resultsSummary");
const resultsTable = document.getElementById("resultsTable");
const resultsHead = document.getElementById("resultsHead");
const resultsSearchInput = document.getElementById("resultsSearchInput");
const questionFixInput = document.getElementById("questionFixInput");
const questionFixApplyBtn = document.getElementById("questionFixApplyBtn");
const recalculateFinishedBtn = document.getElementById("recalculateFinishedBtn");
const questionFixStatus = document.getElementById("questionFixStatus");
const activeSessionsStatus = document.getElementById("activeSessionsStatus");
const activeSessionsBody = document.getElementById("activeSessionsBody");
const refreshActiveSessionsBtn = document.getElementById("refreshActiveSessions");
const autoRefreshCheckbox = document.getElementById("autoRefreshCheckbox");

let pendingImportRows = [];
let lastImportedAccounts = [];
let allStudents = [];
const sessionDetailsCache = new Map();
const manualCheckModeBySession = new Map();
const detailsFilterBySession = new Map();
const detailsSubjectFocusBySession = new Map();
const expandedDetailsSessionIds = new Set();
let resultsViewMode = "new";
let allResults = [];
let resultsLoadToken = 0;
let resultsSearchTimer = null;
let resultsSearchQuery = "";
let activeSessions = [];
let activeSessionsRefreshInterval = null;
const statsLoaded = { results: false, students: false, active: false };
let serverStats = null;
let currentPeriodId = ""; // "" = усі періоди (вибраний навчальний рік / сесія)

/** Номер предмета за вибором у файлі імпорту (колонка C) → slug і назва. */
const IMPORT_ELECTIVES = [
  [1, "english", "Англійська мова"],
  [2, "ukr_literature", "Українська література"],
  [3, "physics", "Фізика"],
  [4, "chemistry", "Хімія"],
  [5, "geography", "Географія"],
  [6, "biology", "Біологія"],
];

function importElectiveLabel(slug) {
  const hit = IMPORT_ELECTIVES.find((e) => e[1] === slug);
  return hit ? hit[2] : String(slug || "");
}

/** Значення колонки C → slug: номер 1–6 (також приймається назва або slug предмета). */
function importElectiveSlug(value) {
  const raw = String(value == null ? "" : value).trim();
  if (!raw) return "";
  if (/^\d+([.,]0+)?$/.test(raw)) {
    const n = parseInt(raw, 10);
    const byNum = IMPORT_ELECTIVES.find((e) => e[0] === n);
    return byNum ? byNum[1] : "";
  }
  const low = raw.toLowerCase();
  const byName = IMPORT_ELECTIVES.find((e) => e[1] === low || e[2].toLowerCase() === low);
  return byName ? byName[1] : "";
}

function normalizeHeaderKey(k) {
  return String(k || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
}

/** CSV з Excel буває у UTF-8 або Windows-1251 — пробуємо обидва. */
function decodeCsvBytes(buf) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch (_) {
    text = new TextDecoder("windows-1251").decode(buf);
  }
  return text.replace(/^﻿/, "");
}

/**
 * Таблиця (масив рядків) → рядки імпорту.
 * Колонка A — ПІБ, B — клас, C — номер предмета за вибором. Перший рядок із заголовками пропускається.
 * Старий формат із заголовками fullName / className / electiveSubject (+ login, password) теж підтримується.
 * Результат: [{ line, fullName, className, electiveRaw, electiveSubject, login, password, error }]
 */
function importRowsFromMatrix(matrix) {
  const cell = (row, i) => (i >= 0 && row && row[i] != null ? String(row[i]).trim() : "");
  let cols = { fullName: 0, className: 1, elective: 2, login: -1, password: -1 };
  let start = 0;

  const first = (matrix[0] || []).map(normalizeHeaderKey);
  if (first.includes("fullname")) {
    cols = {
      fullName: first.indexOf("fullname"),
      className: first.indexOf("classname"),
      elective: first.indexOf("electivesubject"),
      login: first.indexOf("login"),
      password: first.indexOf("password"),
    };
    start = 1;
  } else if (/^(піб|п\.і\.б|фіо|ф\.и\.о|прізвище|учень|ім'я|name)/i.test(cell(matrix[0], 0))) {
    start = 1; // рядок заголовків з шаблону
  }

  const rows = [];
  for (let i = start; i < matrix.length; i += 1) {
    const r = matrix[i];
    const fullName = cell(r, cols.fullName).replace(/\s+/g, " ");
    const className = cell(r, cols.className);
    const electiveRaw = cell(r, cols.elective);
    if (!fullName && !className && !electiveRaw) continue; // порожній рядок
    const electiveSubject = importElectiveSlug(electiveRaw);
    let error = "";
    if (!fullName) error = "Немає ПІБ (колонка A)";
    else if (!className) error = "Немає класу (колонка B)";
    else if (!electiveRaw) error = "Немає номера предмета (колонка C)";
    else if (!electiveSubject) error = `Невідомий номер предмета «${electiveRaw}» — потрібно від 1 до 6`;
    rows.push({
      line: i + 1,
      fullName,
      className,
      electiveRaw,
      electiveSubject,
      login: cell(r, cols.login),
      password: cell(r, cols.password),
      error,
    });
  }
  return rows;
}

function parseFileToRows(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const name = (file.name || "").toLowerCase();
    const isText = name.endsWith(".csv") || name.endsWith(".txt");
    reader.onload = (e) => {
      try {
        const data = e.target.result;
        const wb = isText
          ? window.XLSX.read(decodeCsvBytes(data), { type: "string", raw: true }) // raw: «10-11» не стає датою
          : window.XLSX.read(data, { type: "array" });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        if (!sheet || !sheet["!ref"]) return resolve([]);
        // читаємо завжди від A1, навіть якщо перші рядки/колонки порожні
        const range = window.XLSX.utils.decode_range(sheet["!ref"]);
        range.s.r = 0;
        range.s.c = 0;
        const matrix = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false, range });
        resolve(importRowsFromMatrix(matrix));
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error("Не вдалося прочитати файл"));
    reader.readAsArrayBuffer(file);
  });
}

/** Шаблон для заповнення: заголовки A–C і довідка з номерами предметів праворуч. */
function downloadImportTemplate() {
  if (typeof window.XLSX === "undefined") {
    window.alert("Не завантажилася бібліотека Excel. Перевірте інтернет і оновіть сторінку.");
    return;
  }
  const aoa = [["ПІБ", "Клас", "Номер предмета за вибором", "", "№", "Предмет за вибором"]];
  IMPORT_ELECTIVES.forEach(([num, , label]) => aoa.push(["", "", "", "", num, label]));
  const ws = window.XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [{ wch: 34 }, { wch: 10 }, { wch: 28 }, { wch: 4 }, { wch: 5 }, { wch: 26 }];
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, "Учні");
  window.XLSX.writeFile(wb, "shablon-importu-uchniv.xlsx");
}
document.getElementById("importTemplateBtn")?.addEventListener("click", downloadImportTemplate);

function exportRowsToXlsx(rows, fileName, sheetName) {
  if (typeof window.XLSX === "undefined") {
    throw new Error("Не завантажилася бібліотека Excel.");
  }
  const wb = window.XLSX.utils.book_new();
  const ws = window.XLSX.utils.json_to_sheet(rows);
  window.XLSX.utils.book_append_sheet(wb, ws, sheetName);
  window.XLSX.writeFile(wb, fileName);
}

const IMPORT_PREVIEW_LIMIT = 300;

function renderImportPreview(rows) {
  const body = document.getElementById("importPreviewBody");
  const note = document.getElementById("importPreviewNote");
  if (!body) return;
  // рядки з помилками — першими, щоб їх було видно одразу
  const sorted = rows.filter((r) => r.error).concat(rows.filter((r) => !r.error));
  body.innerHTML = sorted
    .slice(0, IMPORT_PREVIEW_LIMIT)
    .map(
      (r) => `<tr class="${r.error ? "import-row-bad" : ""}">
        <td>${r.line}</td>
        <td>${escapeCell(r.fullName || "—")}</td>
        <td>${escapeCell(r.className || "—")}</td>
        <td>${
          r.electiveSubject
            ? `${escapeCell(r.electiveRaw)} — ${escapeCell(importElectiveLabel(r.electiveSubject))}`
            : escapeCell(r.electiveRaw || "—")
        }</td>
        <td>${r.error ? escapeCell(r.error) : '<span class="import-ok">Готово</span>'}</td>
      </tr>`
    )
    .join("");
  if (note) {
    note.textContent =
      sorted.length > IMPORT_PREVIEW_LIMIT ? `Показано перші ${IMPORT_PREVIEW_LIMIT} з ${sorted.length} рядків.` : "";
  }
}

if (importFile) {
  importFile.addEventListener("change", async () => {
    importStatus.textContent = "";
    importPreviewWrap.classList.add("hidden");
    importResultWrap.classList.add("hidden");
    pendingImportRows = [];
    lastImportedAccounts = [];
    if (exportImportedAccountsXlsxBtn) exportImportedAccountsXlsxBtn.disabled = true;
    importSubmitBtn.disabled = true;

    const f = importFile.files && importFile.files[0];
    if (!f) return;

    if (typeof window.XLSX === "undefined") {
      importStatus.textContent = "Помилка: не завантажилася бібліотека Excel. Перевірте інтернет.";
      return;
    }

    try {
      const rows = await parseFileToRows(f);
      const good = rows.filter((r) => !r.error);
      const bad = rows.length - good.length;
      pendingImportRows = good.map((r) => {
        const out = { fullName: r.fullName, className: r.className, electiveSubject: r.electiveSubject };
        if (r.login) out.login = r.login;
        if (r.password) out.password = r.password;
        return out;
      });
      renderImportPreview(rows);
      importPreviewWrap.classList.toggle("hidden", rows.length === 0);
      importSubmitBtn.disabled = pendingImportRows.length === 0;
      if (!rows.length) {
        importStatus.textContent = "У файлі не знайдено рядків з учнями. Перевірте, що дані — на першому аркуші в колонках A, B, C.";
      } else {
        importStatus.textContent =
          `Знайдено рядків: ${rows.length}. Готово до імпорту: ${good.length}.` +
          (bad ? ` З помилками: ${bad} — їх буде пропущено, виправте файл і завантажте знову.` : "");
      }
    } catch (err) {
      console.error(err);
      importStatus.textContent = "Не вдалося розпізнати файл. Потрібен .xlsx або .csv: колонка A — ПІБ, B — клас, C — номер предмета.";
    }
  });
}

if (importSubmitBtn) {
  importSubmitBtn.addEventListener("click", async () => {
    if (!pendingImportRows.length) return;
    importSubmitBtn.disabled = true;
    importStatus.textContent = "Імпорт…";
    try {
      const res = await fetch(withPeriod("/admin/students/import"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ students: pendingImportRows }),
      });
      const data = await res.json();
      if (!res.ok || data.success === false) {
        throw new Error(data.message || "Помилка імпорту");
      }
      importStatus.textContent = `Імпорт завершено. Записів: ${data.created ? data.created.length : 0}`;
      importResultBody.innerHTML = "";
      lastImportedAccounts = Array.isArray(data.created) ? data.created : [];
      if (exportImportedAccountsXlsxBtn) {
        exportImportedAccountsXlsxBtn.disabled = lastImportedAccounts.length === 0;
      }
      lastImportedAccounts.forEach((row) => {
        const tr = document.createElement("tr");
        if (row.error) {
          tr.innerHTML = `<td colspan="6">${escapeCell(row.error)}${row.fullName ? " (" + escapeCell(row.fullName) + ")" : ""}</td>`;
        } else {
          tr.innerHTML = `
            <td>${escapeCell(row.fullName)}</td>
            <td>${escapeCell(row.className)}</td>
            <td>${escapeCell(importElectiveLabel(row.electiveSubject))}</td>
            <td>${escapeCell(row.login)}</td>
            <td><strong>${escapeCell(row.password)}</strong></td>
            <td>—</td>`;
        }
        importResultBody.appendChild(tr);
      });
      importResultWrap.classList.remove("hidden");
      loadAdminStudents();
      loadOverviewStats();
    } catch (err) {
      console.error(err);
      importStatus.textContent = err.message || "Помилка імпорту";
    } finally {
      importSubmitBtn.disabled = false;
    }
  });
}

function escapeCell(s) {
  const d = document.createElement("div");
  d.textContent = s == null ? "" : String(s);
  return d.innerHTML;
}

const FIXED_SUBJECTS = ["Українська мова", "Математика", "Історія України"];

function safeScore(subjectResults, subjectName) {
  if (!subjectResults || typeof subjectResults !== "object") return 0;
  const subjectData = subjectResults[subjectName];
  return Number(subjectData?.score || 0);
}

function scoreForOptionalSubject(subjectResults) {
  if (!subjectResults || typeof subjectResults !== "object") return 0;
  return Object.entries(subjectResults).reduce((sum, [subject, stats]) => {
    if (FIXED_SUBJECTS.includes(subject)) return sum;
    return sum + Number(stats?.score || 0);
  }, 0);
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("uk-UA");
}

function formatScoreFraction(scoreValue, maxValue) {
  const score = Number(scoreValue) || 0;
  const max = Number(maxValue) || 0;
  if (max > 0) return `${score} / ${max}`;
  return String(score);
}

function createDetailsCellButton(index) {
  const button = document.createElement("button");
  button.textContent = "Деталі";
  button.dataset.index = String(index);
  button.className = "details-btn";
  return button;
}

function createDetailsRow(report, index) {
  const detailsRow = document.createElement("tr");
  detailsRow.className = "details-row";
  detailsRow.id = `details-${index}`;
  detailsRow.dataset.sessionId = String(report?.sessionId || "");
  detailsRow.style.display = "none";

  const cell = document.createElement("td");
  cell.colSpan = 16;

  cell.innerHTML = `<div class="hint">Натисніть "Деталі", щоб завантажити звіт по відповідях.</div>`;

  detailsRow.appendChild(cell);
  return detailsRow;
}

function answerStatusBadge(status) {
  const s = String(status || "").trim().toLowerCase();
  if (s.includes("анульовано")) return `<span class="status-annulled">⛔ анульовано</span>`;
  if (s === "правильно") return `<span class="status-ok">✔ правильно</span>`;
  if (s === "не відповів") return `<span>— не відповів</span>`;
  return `<span class="status-bad">✖ неправильно</span>`;
}

function isStatusCorrect(status) {
  return String(status || "").trim().toLowerCase() === "правильно";
}

function isStatusEmpty(status) {
  return String(status || "").trim().toLowerCase() === "не відповів";
}

function isManuallyReviewed(item) {
  return !!(item && item.reviewed === true);
}

function escapeAttr(value) {
  return escapeCell(value).replace(/"/g, "&quot;");
}

function sessionStatusBadge(status) {
  const raw = String(status || "").trim();
  const s = raw.toLowerCase();
  if (s.includes("анульовано")) return `<span class="status-annulled">⛔ ${escapeCell(raw)}</span>`;
  if (s === "finished") return `<span class="status-finished">finished</span>`;
  if (!raw) return "—";
  return escapeCell(raw);
}

function isAnnulledStatus(status) {
  return String(status || "").toLowerCase().includes("анульовано");
}

function renderResultsSummary(results) {
  if (!resultsSummary) return;
  if (!Array.isArray(results) || results.length === 0) {
    resultsSummary.innerHTML = "";
    return;
  }
  const total = results.length;
  const annulled = results.filter((r) => isAnnulledStatus(r.status)).length;
  const finished = total - annulled;
  resultsSummary.innerHTML = `
    <div class="results-summary-item">Усього: ${escapeCell(String(total))}</div>
    <div class="results-summary-item">Завершені: ${escapeCell(String(finished))}</div>
    <div class="results-summary-item">Анульовані: ${escapeCell(String(annulled))}</div>
  `;
}

function renderDetailsContent(containerCell, sessionId, answers) {
  const rows = Array.isArray(answers) ? answers : [];
  if (rows.length === 0) {
    containerCell.innerHTML = `<div class="hint">Немає деталізації відповідей.</div>`;
    return;
  }
  const sid = String(sessionId || "").trim();
  const manualMode = manualCheckModeBySession.get(sid) === true;
  const onlyNeedsCheck = detailsFilterBySession.get(sid) === true;
  const allSubjects = [...new Set(rows.map((x) => String(x.subject || "—")).filter((x) => x.trim()))].sort((a, b) =>
    a.localeCompare(b, "uk-UA")
  );
  let subjectFocus = String(detailsSubjectFocusBySession.get(sid) || "").trim();
  if (subjectFocus && !allSubjects.includes(subjectFocus)) {
    subjectFocus = "";
    detailsSubjectFocusBySession.delete(sid);
  }
  const totalCount = rows.length;
  const correctCount = rows.filter((x) => isStatusCorrect(x.status)).length;
  const emptyCount = rows.filter((x) => isStatusEmpty(x.status)).length;
  const wrongCount = totalCount - correctCount - emptyCount;
  const reviewedCount = rows.filter((x) => isManuallyReviewed(x)).length;
  const visibleRows = onlyNeedsCheck ? rows.filter((x) => !isStatusCorrect(x.status)) : rows;

  const toolbar = document.createElement("div");
  toolbar.className = "manual-review-toolbar";
  toolbar.innerHTML = `
    <label class="manual-review-label">
      <input type="checkbox" class="manual-mode-toggle" ${manualMode ? "checked" : ""} />
      <span>Ручна перевірка</span>
    </label>
    <label class="manual-review-label" style="font-weight:600;">
      <input type="checkbox" class="manual-filter-toggle" ${onlyNeedsCheck ? "checked" : ""} />
      <span>Лише помилки/пропуски</span>
    </label>
    <label class="manual-review-label subject-focus-wrap" style="font-weight:600;">
      <span>Предмет:</span>
      <select class="manual-subject-focus" ${manualMode ? "" : "disabled"}>
        <option value="">Усі предмети</option>
        ${allSubjects
          .map(
            (subject) =>
              `<option value="${escapeCell(subject)}" ${
                subjectFocus === subject ? "selected" : ""
              }>${escapeCell(subject)}</option>`
          )
          .join("")}
      </select>
    </label>
    <button type="button" class="btn-admin secondary details-fill-missing-btn">Заповнити пропуски (+)</button>
    <div class="results-summary">
      <div class="results-summary-item">Всього: ${escapeCell(String(totalCount))}</div>
      <div class="results-summary-item">✔ ${escapeCell(String(correctCount))}</div>
      <div class="results-summary-item">✖ ${escapeCell(String(wrongCount))}</div>
      <div class="results-summary-item">— ${escapeCell(String(emptyCount))}</div>
      <div class="results-summary-item">Перевірено вручну: ${escapeCell(String(reviewedCount))}</div>
    </div>
    <span class="hint">"+" виставляє правильну відповідь; у ручному режимі доступно "✓/✕".</span>
  `;

  const wrap = document.createElement("div");
  wrap.className = "admin-table-wrap";
  const tbl = document.createElement("table");
  tbl.innerHTML = `
    <thead>
      <tr>
        <th>№</th>
        <th>Предмет</th>
        <th>Питання</th>
        <th>Відповідь учня</th>
        <th>Правильна</th>
        <th>Статус</th>
        <th>Ручна відмітка</th>
        <th>Перевірка</th>
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const body = tbl.querySelector("tbody");
  visibleRows.forEach((item) => {
    const tr = document.createElement("tr");
    if (isManuallyReviewed(item)) tr.classList.add("details-reviewed");
    if (subjectFocus) {
      if (String(item.subject || "").trim() === subjectFocus) tr.classList.add("details-subject-focused");
      else tr.classList.add("details-subject-muted");
    }
    if (isStatusCorrect(item.status)) tr.classList.add("details-status-correct");
    else if (isStatusEmpty(item.status)) tr.classList.add("details-status-empty");
    else tr.classList.add("details-status-wrong");
    const qid = String(item.questionId || "");
    const isCorrect = isStatusCorrect(item.status);
    const quickButton = manualMode
      ? ""
      : `<button type="button" class="grade-btn ${
          isCorrect ? "grade-btn-minus active" : "grade-btn-plus"
        }" data-session-id="${escapeCell(sid)}" data-question-id="${escapeCell(
          qid
        )}" data-mark="${isCorrect ? "incorrect" : "auto"}" title="${
          isCorrect ? "Зняти зарахування (позначити як неправильно)" : "Поставити правильну відповідь"
        }">${isCorrect ? "−" : "+"}</button>`;
    const controls = `
      <div class="grade-actions">
        ${quickButton}
        <button type="button" class="grade-btn ${
          isManuallyReviewed(item) ? "grade-btn-reviewed active" : "grade-btn-reviewed"
        }" data-session-id="${escapeCell(sid)}" data-question-id="${escapeCell(
      qid
    )}" data-toggle-reviewed="1" title="${
      isManuallyReviewed(item) ? "Зняти відмітку ручної перевірки" : "Позначити як перевірено вручну"
    }">${isManuallyReviewed(item) ? "Перевірено" : "Відмітити"}</button>
        ${manualMode
          ? `<button type="button" class="grade-btn grade-btn-ok" data-session-id="${escapeCell(
              sid
            )}" data-question-id="${escapeCell(
              qid
            )}" data-mark="correct" title="Позначити як правильно">✓</button>
        <button type="button" class="grade-btn grade-btn-bad" data-session-id="${escapeCell(
          sid
        )}" data-question-id="${escapeCell(
              qid
            )}" data-mark="incorrect" title="Позначити як неправильно">✕</button>`
          : ""}
      </div>
    `;
    const pairRows = Array.isArray(item.matchPairs) ? item.matchPairs : [];
    const pairControls =
      manualMode && pairRows.length
        ? `<div class="pair-review-wrap">
            <div class="pair-review-title">Matching по елементах:</div>
            ${pairRows
              .map(
                (pair) => `<div class="pair-review-row">
                  <span class="pair-review-key">${escapeCell(pair.key || "—")}</span>
                  <span class="pair-review-user">${escapeCell(pair.userValue || "—")}</span>
                  <span class="pair-review-correct">еталон: ${escapeCell(pair.correctValue || "—")}</span>
                  <button type="button" class="grade-btn grade-btn-ok ${
                    pair.correct ? "active" : ""
                  }" data-session-id="${escapeAttr(sid)}" data-question-id="${escapeAttr(
                    qid
                  )}" data-pair-key="${escapeAttr(pair.key || "")}" data-pair-mark="correct" title="Елемент правильний">✓</button>
                  <button type="button" class="grade-btn grade-btn-bad ${
                    !pair.correct ? "active" : ""
                  }" data-session-id="${escapeAttr(sid)}" data-question-id="${escapeAttr(
                    qid
                  )}" data-pair-key="${escapeAttr(pair.key || "")}" data-pair-mark="incorrect" title="Елемент неправильний">✕</button>
                </div>`
              )
              .join("")}
          </div>`
        : "";
    tr.innerHTML = `
      <td>${escapeCell(item.questionNumber != null ? String(item.questionNumber) : "—")}</td>
      <td>${escapeCell(item.subject || "—")}</td>
      <td>${escapeCell(item.question || "—")}</td>
      <td>${escapeCell(item.userAnswer || "—")}</td>
      <td>${escapeCell(item.correctAnswer || "—")}</td>
      <td>${answerStatusBadge(item.status)}</td>
      <td>${isManuallyReviewed(item) ? '<span class="status-ok">✔ перевірено</span>' : "—"}</td>
      <td>${controls}${pairControls}</td>
    `;
    body.appendChild(tr);
  });
  wrap.appendChild(tbl);
  containerCell.innerHTML = "";
  containerCell.appendChild(toolbar);
  containerCell.appendChild(wrap);

  const toggle = containerCell.querySelector(".manual-mode-toggle");
  if (toggle) {
    toggle.addEventListener("change", () => {
      manualCheckModeBySession.set(sid, !!toggle.checked);
      const cached = sessionDetailsCache.get(sid) || rows;
      renderDetailsContent(containerCell, sid, cached);
    });
  }
  const filterToggle = containerCell.querySelector(".manual-filter-toggle");
  if (filterToggle) {
    filterToggle.addEventListener("change", () => {
      detailsFilterBySession.set(sid, !!filterToggle.checked);
      const cached = sessionDetailsCache.get(sid) || rows;
      renderDetailsContent(containerCell, sid, cached);
    });
  }
  const subjectFocusSelect = containerCell.querySelector(".manual-subject-focus");
  if (subjectFocusSelect) {
    subjectFocusSelect.addEventListener("change", () => {
      const nextSubject = String(subjectFocusSelect.value || "").trim();
      if (nextSubject) detailsSubjectFocusBySession.set(sid, nextSubject);
      else detailsSubjectFocusBySession.delete(sid);
      const cached = sessionDetailsCache.get(sid) || rows;
      renderDetailsContent(containerCell, sid, cached);
    });
  }

  const fillMissingBtn = containerCell.querySelector(".details-fill-missing-btn");
  if (fillMissingBtn) {
    fillMissingBtn.disabled = emptyCount === 0;
    fillMissingBtn.addEventListener("click", async () => {
      const targets = rows.filter((x) => isStatusEmpty(x.status) && x.questionId);
      if (!targets.length) return;
      const confirmed = window.confirm(`Зарахувати правильну відповідь для ${targets.length} пропущених питань?`);
      if (!confirmed) return;
      try {
        fillMissingBtn.disabled = true;
        for (const item of targets) {
          await gradeQuestionForStudent(sid, String(item.questionId), "auto");
        }
        const refreshed = sessionDetailsCache.get(sid) || [];
        renderDetailsContent(containerCell, sid, refreshed);
        await loadAdminResults();
      } catch (err) {
        console.error(err);
        window.alert(err.message || "Не вдалося масово заповнити пропущені питання.");
      } finally {
        fillMissingBtn.disabled = false;
      }
    });
  }

  containerCell.querySelectorAll(".grade-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetSessionId = String(btn.dataset.sessionId || "").trim();
      const questionId = String(btn.dataset.questionId || "").trim();
      const toggleReviewed = btn.dataset.toggleReviewed === "1";
      const pairKey = String(btn.dataset.pairKey || "").trim();
      const pairMark = String(btn.dataset.pairMark || "").trim();
      const mark = String(btn.dataset.mark || "").trim();
      if (!targetSessionId || !questionId) return;
      try {
        btn.disabled = true;
        if (toggleReviewed) {
          const current = (sessionDetailsCache.get(targetSessionId) || rows).find(
            (x) => String(x.questionId || "") === questionId
          );
          const nextReviewed = !isManuallyReviewed(current);
          await setQuestionManualReviewed(targetSessionId, questionId, nextReviewed);
        } else {
          if (pairKey && pairMark) {
            await gradeQuestionPairForStudent(targetSessionId, questionId, pairKey, pairMark);
          } else {
            if (!mark) return;
            await gradeQuestionForStudent(targetSessionId, questionId, mark);
          }
        }
        const refreshed = sessionDetailsCache.get(targetSessionId) || [];
        renderDetailsContent(containerCell, targetSessionId, refreshed);
        if (!toggleReviewed) {
          await loadAdminResults();
        }
      } catch (err) {
        console.error(err);
        window.alert(err.message || "Не вдалося оновити оцінку питання.");
      } finally {
        btn.disabled = false;
      }
    });
  });
}

async function fetchSessionDetails(sessionId) {
  if (!sessionId) return [];
  if (sessionDetailsCache.has(sessionId)) return sessionDetailsCache.get(sessionId);
  const response = await fetch(`/admin/results/${encodeURIComponent(sessionId)}/details`);
  const data = await response.json();
  if (!response.ok || data.success === false) {
    throw new Error(data.message || "Не вдалося отримати деталізацію");
  }
  const answers = Array.isArray(data.answers) ? data.answers : [];
  sessionDetailsCache.set(sessionId, answers);
  return answers;
}

async function gradeQuestionForStudent(sessionId, questionId, mark) {
  const response = await fetch(`/admin/results/${encodeURIComponent(sessionId)}/grade-question`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ questionId, mark }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) {
    throw new Error(data.message || "Не вдалося оновити перевірку питання.");
  }
  const answers = Array.isArray(data.answers) ? data.answers : [];
  sessionDetailsCache.set(String(sessionId), answers);
  return answers;
}

async function gradeQuestionPairForStudent(sessionId, questionId, pairKey, mark) {
  const response = await fetch(`/admin/results/${encodeURIComponent(sessionId)}/grade-question-pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ questionId, pairKey, mark }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) {
    throw new Error(data.message || "Не вдалося оновити елемент matching.");
  }
  const answers = Array.isArray(data.answers) ? data.answers : [];
  sessionDetailsCache.set(String(sessionId), answers);
  return answers;
}

async function setQuestionManualReviewed(sessionId, questionId, reviewed) {
  const response = await fetch(`/admin/results/${encodeURIComponent(sessionId)}/review-question`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ questionId, reviewed: !!reviewed }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) {
    throw new Error(data.message || "Не вдалося зберегти ручну відмітку.");
  }
  const answers = Array.isArray(data.answers) ? data.answers : [];
  sessionDetailsCache.set(String(sessionId), answers);
  return answers;
}

function renderTable(results) {
  resultsBody.innerHTML = "";
  if (resultsTable) {
    resultsTable.classList.toggle("admin-table-new", resultsViewMode === "new");
  }
  renderResultsSummary(results);
  if (resultsHead) {
    if (resultsViewMode === "new") {
      resultsHead.innerHTML = `
        <tr class="group-head">
          <th colspan="5">Учень</th>
          <th colspan="2">Іспит</th>
          <th colspan="5">Бали</th>
          <th colspan="1">Ручна перевірка</th>
          <th colspan="1">Завершення</th>
          <th colspan="1">Стан</th>
          <th colspan="1">Дії</th>
        </tr>
        <tr>
          <th class="col-check"><input type="checkbox" class="row-check-all" aria-label="Вибрати всі" /></th>
          <th>№</th>
          <th data-sort="name">ПІБ</th>
          <th data-sort="class">Клас</th>
          <th data-sort="login">Логін</th>
          <th data-sort="variant">Варіант</th>
          <th data-sort="elective">Предмет за вибором</th>
          <th data-sort="ukr">Укр. мова</th>
          <th data-sort="math">Математика</th>
          <th data-sort="history">Історія</th>
          <th>За вибором</th>
          <th data-sort="total">Сумарне</th>
          <th>Перевірка</th>
          <th data-sort="finished">Завершено</th>
          <th data-sort="status">Статус</th>
          <th>Дії</th>
        </tr>
      `;
    } else {
      resultsHead.innerHTML = `
        <tr>
          <th class="col-check"><input type="checkbox" class="row-check-all" aria-label="Вибрати всі" /></th>
          <th>№</th>
          <th data-sort="name">ПІБ</th>
          <th data-sort="class">Клас</th>
          <th data-sort="login">Логін</th>
          <th data-sort="variant">Варіант</th>
          <th data-sort="elective">Предмет за вибором</th>
          <th data-sort="ukr">Укр. мова</th>
          <th data-sort="math">Математика</th>
          <th data-sort="history">Історія</th>
          <th>За вибором (бали)</th>
          <th data-sort="total">Усього</th>
          <th>Перевірка</th>
          <th data-sort="finished">Завершено</th>
          <th data-sort="status">Статус</th>
          <th>Дії</th>
        </tr>
      `;
    }
  }
  markSortedHeader();
  if (!Array.isArray(results) || results.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="16">Немає результатів для відображення.</td>`;
    resultsBody.appendChild(tr);
    return;
  }

  appendResultRows(results, 0);
}

/** Додає рядки таблиці результатів (offset — зсув нумерації при дозавантаженні). */
function appendResultRows(results, offset) {
  results.forEach((report, rawIndex) => {
    const index = rawIndex + offset;
    const row = document.createElement("tr");
    const annulled = isAnnulledStatus(report.status);
    if (resultsViewMode === "new" && annulled) {
      row.classList.add("row-annulled");
    }

    const uaScore = safeScore(report.subjectResults, "Українська мова");
    const mathScore = safeScore(report.subjectResults, "Математика");
    const historyScore = safeScore(report.subjectResults, "Історія України");
    const optionalLegacy = scoreForOptionalSubject(report.subjectResults);

    const fullName =
      report.fullName || `${report.surname || ""} ${report.name || ""}`.trim() || "—";
    const total =
      report.totalScore != null ? report.totalScore : uaScore + mathScore + historyScore + optionalLegacy;
    const variant =
      report.variant != null ? Number(report.variant) || 1 : 1;
    const electiveScore =
      report.electiveScore != null ? Number(report.electiveScore) || 0 : optionalLegacy;
    const electiveMaxScore = report.electiveMaxScore != null ? Number(report.electiveMaxScore) || 0 : 0;
    const ukrScore = report.ukrScore != null ? Number(report.ukrScore) || 0 : uaScore;
    const ukrMaxScore = report.ukrMaxScore != null ? Number(report.ukrMaxScore) || 0 : 0;
    const mathSubjectScore = report.mathScore != null ? Number(report.mathScore) || 0 : mathScore;
    const mathMaxScore = report.mathMaxScore != null ? Number(report.mathMaxScore) || 0 : 0;
    const historySubjectScore =
      report.historyScore != null ? Number(report.historyScore) || 0 : historyScore;
    const historyMaxScore = report.historyMaxScore != null ? Number(report.historyMaxScore) || 0 : 0;
    const totalMaxScore = report.totalMaxScore != null ? Number(report.totalMaxScore) || 0 : 0;
    const reviewedCount = Number(report.manualReviewedCount || 0);
    const reviewedTotal = Number(report.manualReviewTotal || 0);
    const reviewComplete =
      report.manualReviewComplete === true || (reviewedTotal > 0 && reviewedCount >= reviewedTotal);
    const reviewNotStarted = reviewedTotal > 0 && reviewedCount <= 0;
    const reviewPartial = reviewedTotal > 0 && reviewedCount > 0 && reviewedCount < reviewedTotal;
    const reviewText = reviewedTotal > 0 ? `${reviewedCount} / ${reviewedTotal}` : "—";
    const reviewBadge = reviewComplete
      ? `<span class="status-ok">✔ перевірено</span>`
      : `<span class="status-bad">✖ не перевірено</span>`;

    if (!annulled) {
      if (reviewComplete) {
        row.classList.add("row-review-complete");
      } else if (reviewPartial) {
        row.classList.add("row-review-partial");
      } else if (reviewNotStarted) {
        row.classList.add("row-review-not-started");
      }
    }

    row.innerHTML = `
      <td data-label="" class="col-check"><input type="checkbox" class="row-check" data-sid="${escapeCell(String(report.sessionId || ""))}" ${selectedResults.has(String(report.sessionId || "")) ? "checked" : ""} aria-label="Вибрати запис" /></td>
      <td data-label="№" class="${resultsViewMode === "new" ? "score-cell" : ""}">${escapeCell(String(index + 1))}</td>
      <td data-label="ПІБ" class="${resultsViewMode === "new" ? "name-cell" : ""}"><div class="person"><span class="avatar" style="--h:${avatarHue(fullName)}">${escapeCell(initials(fullName))}</span><span class="person-text"><strong>${escapeCell(fullName)}</strong>${periodChipHtml(report.periodId)}</span></div></td>
      <td data-label="Клас">${escapeCell(report.className || report.class || "—")}</td>
      <td data-label="Логін" class="${resultsViewMode === "new" ? "login-cell" : ""}">${escapeCell(report.login || "—")}</td>
      <td data-label="Варіант">${escapeCell(String(variant))}</td>
      <td data-label="${resultsViewMode === "new" ? "Предмет" : "Предмет за вибором"}">${escapeCell(report.electiveSubject || "—")}</td>
      <td data-label="Укр. мова" class="${resultsViewMode === "new" ? "score-cell" : ""}">${scorePill(ukrScore, ukrMaxScore)}</td>
      <td data-label="Математика" class="${resultsViewMode === "new" ? "score-cell" : ""}">${scorePill(mathSubjectScore, mathMaxScore)}</td>
      <td data-label="Історія" class="${resultsViewMode === "new" ? "score-cell" : ""}">${scorePill(historySubjectScore, historyMaxScore)}</td>
      <td data-label="${resultsViewMode === "new" ? "За вибором" : "За вибором (бали)"}" class="${resultsViewMode === "new" ? "score-cell" : ""}">${scorePill(electiveScore, electiveMaxScore)}</td>
      <td data-label="Усього" class="${resultsViewMode === "new" ? "score-cell" : ""}">${scorePill(total, totalMaxScore, true)}</td>
      <td data-label="Ручна перевірка" class="${resultsViewMode === "new" ? "score-cell" : ""}">${escapeCell(reviewText)}<br/>${reviewBadge}</td>
      <td data-label="Завершено">${formatDate(report.finishedAt)}</td>
      <td data-label="Статус">${sessionStatusBadge(report.status || "—")}</td>
      <td data-label="Дії">
        <div class="row-actions">
          <button type="button" class="details-btn" data-index="${index}" data-session-id="${escapeCell(
            String(report.sessionId || "")
          )}">Деталі</button>
          <button type="button" class="move-btn" data-move-session-id="${escapeCell(
            String(report.sessionId || "")
          )}" title="Перенести в інший навчальний рік / сесію">${ICON_MOVE}<span>Перенести</span></button>
          <button type="button" class="delete-btn" data-delete-session-id="${escapeCell(
            String(report.sessionId || "")
          )}" title="Видалити запис" aria-label="Видалити запис">${ICON_TRASH}<span>Видалити</span></button>
        </div>
      </td>
    `;

    const detailsRow = createDetailsRow(report, index);
    const currentSessionId = String(report.sessionId || "").trim();
    const detailsBtn = row.querySelector(".details-btn");
    if (expandedDetailsSessionIds.has(currentSessionId)) {
      detailsRow.style.display = "table-row";
      if (detailsBtn) detailsBtn.textContent = "Сховати";
      const td = detailsRow.querySelector("td");
      if (td) {
        const cachedAnswers = sessionDetailsCache.get(currentSessionId);
        if (Array.isArray(cachedAnswers) && cachedAnswers.length > 0) {
          renderDetailsContent(td, currentSessionId, cachedAnswers);
        } else {
          td.innerHTML = `<div class="hint">Завантаження деталізації...</div>`;
          fetchSessionDetails(currentSessionId)
            .then((answers) => {
              renderDetailsContent(td, currentSessionId, answers);
            })
            .catch((err) => {
              console.error(err);
              td.innerHTML = `<div class="hint">Не вдалося завантажити деталізацію.</div>`;
            });
        }
      }
    }

    resultsBody.appendChild(row);
    resultsBody.appendChild(detailsRow);
  });

}

// ===== Результати: список «чистими числами», усе на клієнті =====
// Сервер віддає один компактний (і кешований) набір рядків з числами; пошук, фільтри та сортування — миттєво в браузері.
// Питання та відповіді ученика довантажуються лише в попапі «Деталі».
const RESULTS_RENDER_FIRST = 30; // скільки рядків малюємо одразу
const RESULTS_RENDER_CHUNK = 60; // далі — порціями, щоб сторінка не зависала
const LITE_STORAGE_PREFIX = "nmt-lite-"; // локальна копія для миттєвого показу
let resultsAll = []; // усі рядки періоду
let resultsView = []; // після пошуку / фільтрів / сортування
let resultsTotal = 0;
let resultsEtag = "";
let resultsRenderTimer = null;

const ELECTIVE_DISPLAY = {
  english: "англійська мова",
  ukr_literature: "українська література",
  physics: "фізика",
  chemistry: "хімія",
  geography: "географія",
  biology: "біологія",
};

function expandLiteRow(cols, row) {
  const o = {};
  cols.forEach((c, i) => (o[c] = row[i]));
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  return {
    sessionId: o.sessionId,
    periodId: o.periodId,
    fullName: o.fullName,
    className: o.className,
    login: o.login,
    variant: o.variant,
    electiveSubject: o.electiveSubject,
    ukrScore: o.ukrScore, ukrMaxScore: o.ukrMax,
    mathScore: o.mathScore, mathMaxScore: o.mathMax,
    historyScore: o.historyScore, historyMaxScore: o.historyMax,
    electiveScore: o.electiveScore, electiveMaxScore: o.electiveMax,
    totalScore: o.totalScore, totalMaxScore: o.totalMax,
    manualReviewedCount: o.reviewed,
    manualReviewTotal: o.reviewTotal,
    manualReviewComplete: o.reviewTotal > 0 && o.reviewed >= o.reviewTotal,
    finishedAt: iso(o.finishedAt),
    startedAt: iso(o.startedAt),
    status: o.status,
    computerNumber: o.computerNumber || "",
    annulled: !!o.annulled,
    subjectResults: {},
    _finishedMs: o.finishedAt || 0,
  };
}

function expandLitePayload(payload) {
  if (!payload || !Array.isArray(payload.rows)) return [];
  return payload.rows.map((r) => expandLiteRow(payload.cols, r));
}

function litePeriodKey() {
  return LITE_STORAGE_PREFIX + (currentPeriodId || "all");
}

function readLocalLite() {
  try {
    const raw = localStorage.getItem(litePeriodKey());
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeLocalLite(etag, payload) {
  try {
    const text = JSON.stringify({ etag, payload });
    if (text.length < 2500000) localStorage.setItem(litePeriodKey(), text);
  } catch (_) {
    /* немає місця / заборонено — не критично */
  }
}

// --- сортування / фільтри / пошук ---
const resultsSort = { key: "", dir: "desc" };
const resultsFilters = { status: "", variant: "", cls: "", elective: "" };
const TEXT_SORT_KEYS = ["name", "class", "login", "elective"];

const SORT_VALUE = {
  name: (r) => r.fullName,
  class: (r) => r.className,
  login: (r) => r.login,
  elective: (r) => r.electiveSubject,
  variant: (r) => Number(r.variant) || 0,
  ukr: (r) => Number(r.ukrScore) || 0,
  math: (r) => Number(r.mathScore) || 0,
  history: (r) => Number(r.historyScore) || 0,
  total: (r) => Number(r.totalScore) || 0,
  finished: (r) => r._finishedMs || 0,
  status: (r) => (r.annulled ? 1 : 0),
};

function computeResultsView() {
  let list = resultsAll;
  const tokens = String(resultsSearchQuery || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const f = resultsFilters;
  const cls = String(f.cls || "").trim().toLowerCase();
  const elective = f.elective ? ELECTIVE_DISPLAY[f.elective] || String(f.elective).toLowerCase() : "";
  if (tokens.length || f.status || f.variant || cls || elective) {
    list = list.filter((r) => {
      if (f.status === "annulled" && !r.annulled) return false;
      if (f.status === "finished" && r.annulled) return false;
      if (f.variant && String(Number(r.variant) || 1) !== f.variant) return false;
      if (cls && !String(r.className || "").toLowerCase().includes(cls)) return false;
      if (elective && !String(r.electiveSubject || "").toLowerCase().includes(elective)) return false;
      if (tokens.length) {
        const hay = `${r.fullName} ${r.login} ${r.className}`.toLowerCase();
        if (!tokens.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }
  const getVal = SORT_VALUE[resultsSort.key];
  if (getVal) {
    const dir = resultsSort.dir === "asc" ? 1 : -1;
    const text = TEXT_SORT_KEYS.includes(resultsSort.key);
    list = list.slice().sort((a, b) => {
      const x = getVal(a);
      const y = getVal(b);
      const c = text
        ? String(x || "").localeCompare(String(y || ""), "uk", { numeric: true, sensitivity: "base" })
        : x - y;
      return c * dir;
    });
  }
  return list;
}

function resultsExtraParams() {
  return "";
}

function markSortedHeader() {
  if (!resultsHead) return;
  resultsHead.querySelectorAll("th[data-sort]").forEach((th) => {
    const active = th.dataset.sort === resultsSort.key;
    th.classList.add("sortable");
    th.classList.toggle("sorted", active);
    th.setAttribute("aria-sort", active ? (resultsSort.dir === "asc" ? "ascending" : "descending") : "none");
    th.dataset.dir = active ? resultsSort.dir : "";
  });
}

// Клік по назві колонки: спадання → зростання → стандартний порядок
resultsHead?.addEventListener("click", (e) => {
  const th = e.target.closest("th[data-sort]");
  if (!th) return;
  const key = th.dataset.sort;
  const firstDir = TEXT_SORT_KEYS.includes(key) ? "asc" : "desc";
  if (resultsSort.key !== key) {
    resultsSort.key = key;
    resultsSort.dir = firstDir;
  } else if (resultsSort.dir === firstDir) {
    resultsSort.dir = firstDir === "asc" ? "desc" : "asc";
  } else {
    resultsSort.key = "";
  }
  applyResultsView();
});

function bindResultsFilter(id, key, delay) {
  const el = document.getElementById(id);
  if (!el) return;
  let timer = null;
  el.addEventListener(el.tagName === "SELECT" ? "change" : "input", () => {
    resultsFilters[key] = String(el.value || "").trim();
    clearTimeout(timer);
    timer = setTimeout(applyResultsView, delay);
  });
}
bindResultsFilter("fltStatus", "status", 0);
bindResultsFilter("fltVariant", "variant", 0);
bindResultsFilter("fltElective", "elective", 0);
bindResultsFilter("fltClass", "cls", 120);

document.getElementById("fltReset")?.addEventListener("click", () => {
  Object.keys(resultsFilters).forEach((k) => (resultsFilters[k] = ""));
  resultsSort.key = "";
  ["fltStatus", "fltVariant", "fltElective", "fltClass"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  applyResultsView();
});

// --- індикатор і малювання ---
function updateResultsLoadingUI() {
  const wrap = document.getElementById("resultsProgress");
  const fill = document.getElementById("resultsProgressFill");
  const text = document.getElementById("resultsProgressText");
  const loaded = allResults.length;
  const active = loaded < resultsTotal;
  if (wrap) {
    wrap.classList.toggle("hidden", !active);
    const pct = resultsTotal > 0 ? Math.min(100, Math.round((loaded / resultsTotal) * 100)) : 0;
    if (fill) fill.style.width = pct + "%";
    if (text) text.textContent = `Відображення результатів: ${loaded} з ${resultsTotal}`;
  }
  const old = document.getElementById("resultsSkeletonRow");
  if (old) old.remove();
  const btn = document.getElementById("resultsMoreBtn");
  if (btn) btn.classList.add("hidden");
}

function updateResultsStatus() {
  if (!statusText) return;
  const filtered = resultsView.length !== resultsAll.length;
  statusText.textContent = filtered
    ? `Знайдено: ${resultsView.length} з ${resultsAll.length}`
    : `Записів: ${resultsAll.length}`;
}

/** Перемальовує таблицю з resultsView: перші рядки одразу, решта — порціями. */
function applyResultsView() {
  clearTimeout(resultsRenderTimer);
  resultsView = computeResultsView();
  resultsTotal = resultsView.length;
  allResults = resultsView.slice(0, RESULTS_RENDER_FIRST);
  renderTable(allResults);
  renderResultsSummary(resultsView);
  updateResultsStatus();
  updateResultsLoadingUI();
  if (typeof refreshStudentDialogHeader === "function") refreshStudentDialogHeader();
  const pump = () => {
    if (allResults.length >= resultsView.length) return updateResultsLoadingUI();
    const from = allResults.length;
    const next = resultsView.slice(from, from + RESULTS_RENDER_CHUNK);
    allResults = allResults.concat(next);
    appendResultRows(next, from);
    updateResultsLoadingUI();
    resultsRenderTimer = setTimeout(pump, 0);
  };
  resultsRenderTimer = setTimeout(pump, 0);
}

function paintResults() {
  applyResultsView();
}

async function fetchResultsLite() {
  const response = await fetch(withPeriod("/admin/results-lite"));
  const data = await response.json();
  if (!response.ok || data.success === false) {
    throw new Error(data.message || "Не вдалося отримати результати");
  }
  return { data, etag: response.headers.get("ETag") || "" };
}

/**
 * Завантажує числа результатів. opts.local — спершу миттєво показати збережену в браузері копію,
 * потім перевірити сервер (кеш Vercel / БД) і оновити, лише якщо дані змінились.
 */
async function loadAdminResults(opts) {
  const token = ++resultsLoadToken;
  const useLocal = !!(opts && opts.local) && Date.now() >= freshUntil;
  if (useLocal) {
    const local = readLocalLite();
    if (local && local.payload) {
      resultsAll = expandLitePayload(local.payload);
      resultsEtag = local.etag || "";
      applyResultsView();
    }
  }
  try {
    const { data, etag } = await fetchResultsLite();
    if (token !== resultsLoadToken) return;
    if (!etag || etag !== resultsEtag || !resultsAll.length) {
      resultsAll = expandLitePayload(data);
      resultsEtag = etag;
      writeLocalLite(etag, data);
      applyResultsView();
    }
  } catch (error) {
    if (token !== resultsLoadToken) return;
    console.error("Помилка завантаження результатів:", error);
    if (!resultsAll.length) {
      statusText.textContent = "Помилка завантаження результатів.";
      resultsBody.innerHTML = "";
    }
  }
}

// сумісність зі старим кодом (кнопка «Показати ще» більше не потрібна)
function maybeLoadMoreResults() {}
function loadMoreResults() {}
document.getElementById("resultsMoreBtn")?.addEventListener("click", () => loadAdminResults());

function applyResultsFiltersAndRender() {
  paintResults();
}

async function deleteResultRecord(sessionId) {
  const sid = String(sessionId || "").trim();
  if (!sid) return;
  const ok = window.confirm("Видалити цей запис тестування? Дію не можна скасувати.");
  if (!ok) return;
  const res = await fetch(`/admin/results/${encodeURIComponent(sid)}`, { method: "DELETE" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.message || "Не вдалося видалити запис.");
  }
  resultsAll = resultsAll.filter((r) => String(r.sessionId || "") !== sid);
  try { localStorage.removeItem(litePeriodKey()); } catch (_) {}
  loadOverviewStats();
  sessionDetailsCache.delete(sid);
  applyResultsFiltersAndRender();
}

function setResultsViewMode(nextMode) {
  resultsViewMode = nextMode === "old" ? "old" : "new";
  if (resultsViewNewBtn) {
    resultsViewNewBtn.classList.toggle("active", resultsViewMode === "new");
    resultsViewNewBtn.classList.toggle("secondary", resultsViewMode !== "new");
  }
  if (resultsViewOldBtn) {
    resultsViewOldBtn.classList.toggle("active", resultsViewMode === "old");
    resultsViewOldBtn.classList.toggle("secondary", resultsViewMode !== "old");
  }
  applyResultsFiltersAndRender();
}

resultsViewNewBtn?.addEventListener("click", () => setResultsViewMode("new"));
resultsViewOldBtn?.addEventListener("click", () => setResultsViewMode("old"));
resultsSearchInput?.addEventListener("input", (event) => {
  resultsSearchQuery = event.target && event.target.value != null ? String(event.target.value) : "";
  // Пошук виконується на сервері (дані підвантажуються порціями), з невеликою затримкою
  clearTimeout(resultsSearchTimer);
  resultsSearchTimer = setTimeout(applyResultsView, 120);
});

questionFixApplyBtn?.addEventListener("click", async () => {
  const questionId = String(questionFixInput?.value || "").trim();
  if (!questionId) {
    if (questionFixStatus) questionFixStatus.textContent = "Вкажіть ID питання.";
    return;
  }
  const confirmed = window.confirm(
    `Зарахувати питання "${questionId}" як правильне всім завершеним неанульованим сесіям?`
  );
  if (!confirmed) return;
  try {
    if (questionFixApplyBtn) questionFixApplyBtn.disabled = true;
    if (questionFixStatus) questionFixStatus.textContent = "Оновлення результатів...";
    const res = await fetch(withPeriod("/admin/results/mark-question-correct"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questionId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      throw new Error(data.message || "Не вдалося застосувати масове зарахування.");
    }
    if (questionFixStatus) {
      questionFixStatus.textContent =
        `Готово. Перевірено: ${Number(data.affected || 0)}; змінено: ${Number(data.changed || 0)}.`;
    }
    await loadAdminResults();
  } catch (err) {
    console.error(err);
    if (questionFixStatus) questionFixStatus.textContent = err.message || "Помилка оновлення.";
  } finally {
    if (questionFixApplyBtn) questionFixApplyBtn.disabled = false;
  }
});

recalculateFinishedBtn?.addEventListener("click", async () => {
  const confirmed = window.confirm(
    "Перерахувати всі завершені неанульовані сесії за поточним алгоритмом?"
  );
  if (!confirmed) return;
  try {
    if (recalculateFinishedBtn) recalculateFinishedBtn.disabled = true;
    if (questionFixStatus) questionFixStatus.textContent = "Масовий перерахунок...";
    const res = await fetch(withPeriod("/admin/results/recalculate-finished"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      throw new Error(data.message || "Не вдалося перерахувати завершені сесії.");
    }
    if (questionFixStatus) {
      questionFixStatus.textContent =
        `Перерахунок завершено. Оновлено: ${Number(data.updated || 0)} з ${Number(data.total || 0)}.`;
    }
    await loadAdminResults();
  } catch (err) {
    console.error(err);
    if (questionFixStatus) questionFixStatus.textContent = err.message || "Помилка перерахунку.";
  } finally {
    if (recalculateFinishedBtn) recalculateFinishedBtn.disabled = false;
  }
});

const STUDENTS_PAGE = 10;
let studentsTotal = 0;
let studentsQuery = "";
let studentsLoadToken = 0;
let studentsLoadingMore = false;
let studentsAutoStop = false; // після помилки автодогрузка зупиняється (кнопка лишається)
let studentsSearchTimer = null;

function studentRowHtml(row) {
  const sid = escapeCell(String(row.id || ""));
  return `<tr>
      <td class="col-check"><input type="checkbox" class="row-check" data-sid="${sid}" ${
        selectedStudents.has(String(row.id || "")) ? "checked" : ""
      } aria-label="Вибрати" /></td>
      <td data-label="ПІБ"><div class="person"><span class="avatar" style="--h:${avatarHue(row.fullName)}">${escapeCell(
        initials(row.fullName)
      )}</span><span class="person-text"><strong>${escapeCell(row.fullName || "—")}</strong>${periodChipHtml(
        row.periodId
      )}</span></div></td>
      <td data-label="Клас">${escapeCell(row.className || "—")}</td>
      <td data-label="Предмет за вибором">${escapeCell(row.electiveSubject || "—")}</td>
      <td data-label="Логін">${escapeCell(row.login || "—")}</td>
      <td data-label="Пароль"><code class="pw">${escapeCell(row.password || "— (змініть у «Редагувати»)")}</code></td>
      <td data-label="Створено">${escapeCell(formatDate(row.createdAt))}</td>
      <td data-label="Дії"><div class="row-actions"><button type="button" class="details-btn" data-edit-student-id="${sid}" title="Редагувати обліковий запис">Редагувати</button><button type="button" class="move-btn" data-move-student-id="${sid}" title="Перенести в інший навчальний рік / сесію">${ICON_MOVE}<span>Перенести</span></button><button type="button" class="delete-btn" data-delete-student-id="${sid}" title="Видалити обліковий запис">${ICON_TRASH}<span>Видалити</span></button></div></td>
    </tr>`;
}

function renderStudentsTable() {
  studentsBody.innerHTML = allStudents.map(studentRowHtml).join("");
  renderStudentsFooter();
}

function renderStudentsFooter() {
  if (studentsStatus) {
    studentsStatus.textContent = studentsQuery.trim()
      ? `Знайдено: ${studentsTotal}. Показано: ${allStudents.length}`
      : `Користувачів: ${studentsTotal}. Показано: ${allStudents.length}`;
  }
  const more = document.getElementById("studentsMoreBtn");
  if (more) {
    const left = studentsTotal - allStudents.length;
    more.classList.toggle("hidden", left <= 0);
    more.disabled = studentsLoadingMore;
    more.textContent = studentsLoadingMore
      ? "Завантаження..."
      : `Показати ще (${left})`;
  }
}

async function fetchStudentsPage(skip, limit) {
  const q = encodeURIComponent(String(studentsQuery || "").trim());
  const response = await fetch(withPeriod(`/admin/students?limit=${limit}&skip=${skip}&q=${q}`));
  const data = await response.json();
  if (!response.ok || data.success === false) {
    throw new Error(data.message || "Не вдалося отримати користувачів");
  }
  return data;
}

/** Перші 10 користувачів (з урахуванням пошуку); далі — кнопка «Показати ще». */
async function loadAdminStudents() {
  if (!studentsStatus || !studentsBody) return;
  const token = ++studentsLoadToken;
  try {
    const data = await fetchStudentsPage(0, STUDENTS_PAGE);
    if (token !== studentsLoadToken) return;
    allStudents = Array.isArray(data.students) ? data.students : [];
    studentsTotal = Number(data.total) || allStudents.length;
    renderStudentsTable();
    studentsAutoStop = false;
    setTimeout(maybeLoadMoreStudents, 150); // дальше список дотягується автоматично
  } catch (error) {
    if (token !== studentsLoadToken) return;
    console.error("Помилка завантаження користувачів:", error);
    studentsStatus.textContent = "Помилка завантаження користувачів.";
    studentsBody.innerHTML = "";
  }
}

const STUDENTS_BG_CHUNK = 25;

/** Догружає наступну порцію і додає рядки без перемальовування всієї таблиці. */
async function loadMoreStudents(limit = STUDENTS_BG_CHUNK) {
  if (studentsLoadingMore || allStudents.length >= studentsTotal) return;
  studentsLoadingMore = true;
  renderStudentsFooter();
  const token = studentsLoadToken;
  try {
    const data = await fetchStudentsPage(allStudents.length, limit);
    if (token !== studentsLoadToken) return;
    const rows = Array.isArray(data.students) ? data.students : [];
    studentsTotal = Number(data.total) || studentsTotal;
    if (!rows.length) {
      studentsTotal = allStudents.length; // більше немає що вантажити
    } else {
      allStudents = allStudents.concat(rows);
      studentsBody.insertAdjacentHTML("beforeend", rows.map(studentRowHtml).join(""));
    }
  } catch (error) {
    console.error("Помилка підвантаження користувачів:", error);
    studentsAutoStop = true;
  } finally {
    studentsLoadingMore = false;
    renderStudentsFooter();
    setTimeout(maybeLoadMoreStudents, 150);
  }
}

document.getElementById("studentsMoreBtn")?.addEventListener("click", () => {
  studentsAutoStop = false;
  loadMoreStudents();
});

// Автоматична фонова догрузка: після першої порції список сам дотягується по 25 записів до кінця
function maybeLoadMoreStudents() {
  if (studentsAutoStop || studentsLoadingMore || allStudents.length >= studentsTotal) return;
  loadMoreStudents();
}
document.getElementById("studentsSearchInput")?.addEventListener("input", (e) => {
  studentsQuery = e.target.value;
  clearTimeout(studentsSearchTimer);
  studentsSearchTimer = setTimeout(loadAdminStudents, 350);
});

/** Для експорту: усі користувачі порціями по 1000 (лише за кліком). */
async function fetchAllStudentsForExport() {
  const out = [];
  const savedQuery = studentsQuery;
  studentsQuery = "";
  try {
    for (let skip = 0; ; skip += 1000) {
      const data = await fetchStudentsPage(skip, 1000);
      const rows = Array.isArray(data.students) ? data.students : [];
      out.push(...rows);
      if (!rows.length || out.length >= (Number(data.total) || 0)) break;
    }
  } finally {
    studentsQuery = savedQuery;
  }
  return out;
}

if (exportXlsxBtn) {
  exportXlsxBtn.addEventListener("click", () => {
    window.location.href = withPeriod("/admin/export/results.xlsx");
  });
}

if (exportImportedAccountsXlsxBtn) {
  exportImportedAccountsXlsxBtn.addEventListener("click", () => {
    const rows = (lastImportedAccounts || []).map((row) => ({
      "ПІБ": row.fullName || "—",
      "Клас": row.className || "—",
      "Предмет за вибором": row.electiveSubject ? importElectiveLabel(row.electiveSubject) : "—",
      "Логін": row.login || "—",
      "Пароль": row.password || "—",
      "Примітка": row.error || "—",
    }));
    if (!rows.length) {
      importStatus.textContent = "Немає створених облікових записів для експорту.";
      return;
    }
    exportRowsToXlsx(rows, "created-accounts.xlsx", "Створені акаунти");
  });
}

if (exportAllAccountsXlsxBtn) {
  exportAllAccountsXlsxBtn.addEventListener("click", async () => {
    if (studentsStatus) studentsStatus.textContent = "Підготовка експорту...";
    let all = [];
    try {
      all = await fetchAllStudentsForExport();
    } catch (e) {
      if (studentsStatus) studentsStatus.textContent = "Не вдалося завантажити список для експорту.";
      return;
    }
    renderStudentsTable();
    const rows = all.map((row) => ({
      "ПІБ": row.fullName || "—",
      "Клас": row.className || "—",
      "Предмет за вибором": row.electiveSubject || "—",
      "Логін": row.login || "—",
      "Пароль": row.password || "—",
      "Створено": formatDate(row.createdAt),
    }));
    if (!rows.length) {
      if (studentsStatus) studentsStatus.textContent = "Немає користувачів для експорту.";
      return;
    }
    exportRowsToXlsx(rows, "all-created-accounts.xlsx", "Користувачі");
  });
}

function syncStudentCardsBtn() {
  if (!exportStudentCardsPdfBtn || exportStudentCardsPdfBtn.disabled) return;
  const n = selectedStudents.size;
  exportStudentCardsPdfBtn.textContent = n
    ? `Картки для друку (PDF · ${n})`
    : "Картки для друку (PDF)";
}

if (exportStudentCardsPdfBtn) {
  exportStudentCardsPdfBtn.addEventListener("click", async () => {
    const ids = [...selectedStudents];
    const prevLabel = exportStudentCardsPdfBtn.textContent;
    exportStudentCardsPdfBtn.disabled = true;
    exportStudentCardsPdfBtn.textContent = "Готуємо PDF...";
    if (studentsStatus) studentsStatus.textContent = "Готуємо PDF з картками...";
    try {
      const res = await fetch(withPeriod("/admin/export/student-cards.pdf"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: ids.length ? ids : undefined,
          q: ids.length ? "" : String(studentsQuery || "").trim(),
          siteUrl: window.location.origin,
        }),
      });
      const type = res.headers.get("content-type") || "";
      if (!res.ok || type.indexOf("pdf") === -1) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || "Не вдалося створити PDF");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const opened = window.open(url, "_blank");
      if (!opened) {
        const a = document.createElement("a");
        a.href = url;
        a.download = "kartky-uchniv.pdf";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      if (studentsStatus) {
        studentsStatus.textContent = opened
          ? "PDF відкрито в новій вкладці — можна друкувати картки."
          : "PDF завантажено. Відкрийте файл і надрукуйте картки.";
      }
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    } catch (err) {
      console.error(err);
      if (studentsStatus) studentsStatus.textContent = err.message || "Не вдалося створити PDF";
    } finally {
      exportStudentCardsPdfBtn.disabled = false;
      exportStudentCardsPdfBtn.textContent = prevLabel;
      syncStudentCardsBtn();
    }
  });
}

const examGateStatus = document.getElementById("examGateStatus");
const examOpenBtn = document.getElementById("examOpenBtn");
const examCloseBtn = document.getElementById("examCloseBtn");

async function loadExamGate() {
  if (!examGateStatus) return;
  try {
    const res = await fetch("/admin/exam-settings");
    const data = await res.json();
    const open = data.success && data.testingOpen;
    examGateStatus.textContent = open
      ? "Статус: тестування відкрите. Учні можуть увійти та почати сесію."
      : "Статус: тестування закрите. Учні не можуть увійти.";
    const overviewExamStatus = document.getElementById("overviewExamStatus");
    if (overviewExamStatus) {
      overviewExamStatus.textContent = open ? "Тестування відкрите" : "Тестування закрите";
    }
    const topbarExamStatus = document.getElementById("topbarExamStatus");
    if (topbarExamStatus) {
      topbarExamStatus.textContent = open ? "Тестування відкрите" : "Тестування закрите";
    }
    document.querySelectorAll("[data-exam-dot]").forEach((dot) => {
      dot.classList.toggle("ok", !!open);
    });
    if (examOpenBtn) examOpenBtn.disabled = !!open;
    if (examCloseBtn) examCloseBtn.disabled = !open;
    if (data.success) renderStudentVariant(data.studentVariant);
    if (data.success) renderExamCodes(data);
    if (data.success) renderReviewGate(!!open, !!data.reviewOpen);
  } catch (e) {
    console.error(e);
    examGateStatus.textContent = "Не вдалося отримати статус.";
  }
}

/* --- Розбір помилок для учнів (діє, лише поки тестування закрите) --- */
const reviewToggleBtn = document.getElementById("reviewToggleBtn");
let reviewGateOn = false;

function renderReviewGate(testingOpen, reviewOpen) {
  reviewGateOn = reviewOpen && !testingOpen;
  const status = document.getElementById("reviewStatus");
  if (status) {
    status.textContent = testingOpen
      ? "Розбір недоступний, поки тестування відкрите."
      : reviewGateOn
      ? "Розбір відкрито: учні можуть увійти й переглянути свої помилки."
      : "Розбір закрито: учні бачать лише повідомлення «Тестування закрито».";
  }
  document.getElementById("reviewDot")?.classList.toggle("ok", reviewGateOn);
  if (reviewToggleBtn) {
    reviewToggleBtn.textContent = reviewGateOn ? "Закрити розбір помилок" : "Відкрити розбір помилок";
    reviewToggleBtn.classList.toggle("danger", reviewGateOn);
    reviewToggleBtn.classList.toggle("success", !reviewGateOn);
    reviewToggleBtn.disabled = testingOpen;
    reviewToggleBtn.title = testingOpen ? "Спершу закрийте тестування" : "";
  }
}

reviewToggleBtn?.addEventListener("click", async () => {
  const next = !reviewGateOn;
  const question = next
    ? "Відкрити розбір помилок?\n\n" +
      "Наслідки:\n" +
      "• на сторінці входу з'явиться форма «Розбір помилок»;\n" +
      "• кожен учень зі своїм логіном і паролем побачить свої відповіді та ПРАВИЛЬНІ відповіді на всі питання;\n" +
      "• після цього цей варіант тесту вже не можна вважати таємним;\n" +
      "• розбір вимкнеться сам, щойно тестування буде відкрито."
    : "Закрити розбір помилок?\n\nУчні більше не зможуть увійти в розбір, а ті, хто зараз його переглядає, повернуться на сторінку входу.";
  if (!window.confirm(question)) return;
  reviewToggleBtn.disabled = true;
  try {
    const res = await fetch("/admin/exam-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ review: next }),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
    showToast(next ? "Розбір помилок відкрито" : "Розбір помилок закрито", "success");
  } catch (e) {
    console.error(e);
    alert(e.message || "Не вдалося змінити режим розбору");
  }
  await loadExamGate();
});

/* --- Коди доступу до етапів --- */
const examCodesForm = document.getElementById("examCodesForm");
const stage1CodeInput = document.getElementById("stage1CodeInput");
const stage2CodeInput = document.getElementById("stage2CodeInput");
const examCodesSaveBtn = document.getElementById("examCodesSaveBtn");
const examCodesStatus = document.getElementById("examCodesStatus");
let examCodesDirty = false;

/** Варіант і коди змінює лише роль із правом "exam.config"; решта бачить їх без можливості редагування. */
function syncExamConfigAccess() {
  const canEdit = hasPerm("exam.config");
  ["stage1CodeInput", "stage2CodeInput"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.readOnly = !canEdit;
  });
  document.querySelectorAll("[data-exam-readonly-note]").forEach((el) => el.classList.toggle("hidden", canEdit));
  document.querySelectorAll("#studentVariantBtns button").forEach((b) => {
    if (!canEdit) b.disabled = !b.classList.contains("active");
  });
}

function renderExamCodes(data) {
  syncExamConfigAccess();
  // loadExamGate викликається повторно — не затираємо те, що адміністратор зараз набирає
  if (!stage1CodeInput || !stage2CodeInput || examCodesDirty) return;
  if (typeof data.stage1Code === "string") stage1CodeInput.value = data.stage1Code;
  if (typeof data.stage2Code === "string") stage2CodeInput.value = data.stage2Code;
}

examCodesForm?.addEventListener("input", () => {
  examCodesDirty = true;
  if (examCodesStatus) examCodesStatus.textContent = "";
});

examCodesForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const stage1Code = stage1CodeInput.value.trim();
  const stage2Code = stage2CodeInput.value.trim();
  examCodesSaveBtn.disabled = true;
  try {
    const res = await fetch("/admin/exam-codes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stage1Code, stage2Code }),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося зберегти коди");
    examCodesDirty = false;
    renderExamCodes(data);
    examCodesStatus.textContent = "Коди збережено.";
  } catch (err) {
    console.error(err);
    examCodesStatus.textContent = err.message || "Не вдалося зберегти коди";
  } finally {
    examCodesSaveBtn.disabled = false;
  }
});

/* --- Варіант, у який входять учні (обирає лише адміністратор) --- */
const studentVariantBox = document.getElementById("studentVariantBtns");
const studentVariantStatus = document.getElementById("studentVariantStatus");
const STUDENT_VARIANT_REQUIRED = ["ukr_language", "math", "history"];
/** 1 і 2 — вбудовані бланки; решту додає розділ «Створення тестів». */
let studentVariantOptions = [
  { number: 1, title: "", builtin: true },
  { number: 2, title: "", builtin: true },
];
let currentStudentVariant = 1;

function studentVariantReady(v) {
  // Сервер уже враховує режим «один предмет» і повертає готовність у списку варіантів.
  if (typeof v.ready === "boolean") return v.ready;
  if (v.singleSubjectMode) return !!(v.counts && v.counts[v.singleSubject] > 0);
  return v.builtin || STUDENT_VARIANT_REQUIRED.every((s) => v.counts && v.counts[s] > 0);
}

function renderStudentVariant(variant) {
  const n = Number(variant);
  currentStudentVariant = Number.isInteger(n) && n >= 1 ? n : 1;
  if (!studentVariantBox) return;
  studentVariantBox.textContent = "";
  let options = studentVariantOptions;
  if (!options.some((o) => o.number === currentStudentVariant)) {
    options = [...options, { number: currentStudentVariant, title: "", builtin: true }];
  }
  let currentLabel = "варіант " + currentStudentVariant;
  options.forEach((o) => {
    const on = o.number === currentStudentVariant;
    const ready = studentVariantReady(o);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-admin" + (on ? " active" : " secondary");
    btn.dataset.studentVariant = String(o.number);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = "Варіант " + o.number + (o.title && !o.builtin ? " · " + o.title : "");
    if (!ready && !on) {
      btn.disabled = true;
      btn.title = o.singleSubjectMode
        ? "Варіант не готовий: немає питань з обраного предмета"
        : "Варіант не готовий: немає питань з української мови, математики або історії";
    }
    if (on) currentLabel = "варіант " + o.number + (o.title && !o.builtin ? " («" + o.title + "»)" : "");
    studentVariantBox.appendChild(btn);
  });
  if (studentVariantStatus) studentVariantStatus.textContent = `Зараз учні входять у ${currentLabel}.`;
  syncExamConfigAccess();
}

async function loadStudentVariantOptions() {
  try {
    const res = await fetch("/admin/test-builder/variants", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok || !data.success || !Array.isArray(data.variants)) return;
    studentVariantOptions = data.variants;
    renderStudentVariant(data.studentVariant);
  } catch (e) {
    console.error(e);
  }
}
window.refreshStudentVariantOptions = loadStudentVariantOptions;

studentVariantBox?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-student-variant]");
  if (!btn || btn.disabled || btn.classList.contains("active") || !hasPerm("exam.config")) return;
  const variant = Number(btn.dataset.studentVariant);
  studentVariantBox.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    const res = await fetch("/admin/exam-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variant }),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
    renderStudentVariant(data.studentVariant);
  } catch (err) {
    console.error(err);
    alert(err.message || "Не вдалося змінити варіант");
    renderStudentVariant(currentStudentVariant);
  }
});

loadStudentVariantOptions();

const EXAM_OPEN_CONFIRM =
  "Відкрити тестування?\n\n" +
  "Наслідки:\n" +
  "• учні зможуть увійти та розпочати тест;\n" +
  "• розбір помилок, якщо він був відкритий, вимкнеться;\n" +
  "• на сторінці входу зникне повідомлення «Тестування закрито» — форма входу з'явиться сама.";

function examCloseConfirmText() {
  const n = Array.isArray(activeSessions) ? activeSessions.length : 0;
  return (
    "Закрити тестування?\n\n" +
    "Наслідки:\n" +
    `• усі активні сесії учнів буде завершено (зараз активних: ${n}) — продовжити тест вони не зможуть;\n` +
    "• збережені відповіді зарахуються й потраплять у результати;\n" +
    "• учнів одразу перекине на сторінку входу, увійти знову вони не зможуть, доки тестування не відкриють.\n\n" +
    "Службових акаунтів (наприклад, test) це не стосується."
  );
}

examOpenBtn?.addEventListener("click", async () => {
  if (!window.confirm(EXAM_OPEN_CONFIRM)) return;
  examOpenBtn.disabled = true;
  try {
    const res = await fetch("/admin/exam-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ open: true }),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
    await loadExamGate();
  } catch (e) {
    console.error(e);
    alert(e.message || "Не вдалося відкрити тестування");
    await loadExamGate();
  }
});

examCloseBtn?.addEventListener("click", async () => {
  if (!window.confirm(examCloseConfirmText())) return;
  examCloseBtn.disabled = true;
  try {
    const res = await fetch("/admin/exam-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ open: false }),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
    showToast(`Тестування закрито. Завершено сесій учнів: ${Number(data.finishedSessions) || 0}`, "success");
    await loadExamGate();
    activeSessionsInFlight = false;
    loadActiveSessions();
  } catch (e) {
    console.error(e);
    alert(e.message || "Не вдалося закрити тестування");
    await loadExamGate();
  }
});

// ===== Прелоадер: прогрес за фактом завантажених даних =====
const PRELOADER_MIN_MS = 700;
const preloaderStart = Date.now();
const TOTAL_LOADER_STEPS = 3;
let loaderSteps = 0;

function setLoaderProgress(pct) {
  const fill = document.querySelector(".loader-fill");
  const pctEl = document.querySelector(".loader-progress");
  if (fill) fill.style.width = pct + "%";
  if (pctEl) pctEl.textContent = Math.round(pct) + "%";
}

function markLoaderStep() {
  loaderSteps = Math.min(loaderSteps + 1, TOTAL_LOADER_STEPS);
  setLoaderProgress((loaderSteps / TOTAL_LOADER_STEPS) * 100);
}

function hidePreloader() {
  const loader = document.getElementById("page-loader");
  if (!loader) return;
  setLoaderProgress(100);
  loader.classList.add("done");
  setTimeout(() => {
    if (loader.parentNode) loader.parentNode.removeChild(loader);
  }, 450);
}

// ===== Оформлення рядків, вибір і ручний перенос записів =====
const ICON_MOVE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h14"/><path d="M13 6l6 6-6 6"/></svg>`;
const ICON_TRASH = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/></svg>`;
const selectedResults = new Set();
const selectedStudents = new Set();

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length || parts[0] === "—") return "?";
  return (parts[0][0] + (parts[1] ? parts[1][0] : "")).toUpperCase();
}

function avatarHue(name) {
  let h = 0;
  const s = String(name || "");
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
}

/** Бал як кольорова «пігулка»: зелений ≥ 75 %, жовтий ≥ 50 %, червоний нижче. */
function scorePill(score, max, strong) {
  const s = Number(score);
  const m = Number(max);
  if (score == null || !(m > 0) || Number.isNaN(s)) return `<span class="pill pill-none">—</span>`;
  const ratio = s / m;
  const tier = ratio >= 0.75 ? "good" : ratio >= 0.5 ? "mid" : "low";
  return `<span class="pill pill-${tier}${strong ? " pill-strong" : ""}">${escapeCell(formatScoreFraction(score, max))}</span>`;
}

function periodById(id) {
  return periodsList.find((p) => p.id === String(id || ""));
}

/** Мітка періоду показується лише у режимі «Усі періоди». */
function periodChipHtml(periodId) {
  if (currentPeriodId) return "";
  const p = periodById(periodId);
  return p ? `<span class="chip">${escapeCell(p.year)} · ${escapeCell(p.name)}</span>` : "";
}

// --- Діалог вибору періоду (перенос / видалення) ---
let pickDialog = null;
function pickPeriodDialog({ title, text, excludeId, checkboxLabel, confirmLabel }) {
  return new Promise((resolve) => {
    if (!pickDialog) {
      pickDialog = document.createElement("dialog");
      pickDialog.className = "admin-dialog";
      document.body.appendChild(pickDialog);
    }
    const options = periodsList
      .filter((p) => p.id !== excludeId)
      .map((p) => `<option value="${escapeCell(p.id)}">${escapeCell(periodLabel(p))}</option>`)
      .join("");
    pickDialog.innerHTML = `
      <div class="dialog-body">
        <h3>${escapeCell(title)}</h3>
        <p class="dialog-text">${escapeCell(text || "")}</p>
        <label class="dialog-field">Навчальний рік / сесія
          <select id="pickPeriodSelect">${options}</select>
        </label>
        ${checkboxLabel ? `<label class="dialog-check"><input type="checkbox" id="pickPeriodCheck" /> ${escapeCell(checkboxLabel)}</label>` : ""}
        <div class="dialog-actions">
          <button type="button" class="btn-admin secondary" data-act="cancel">Скасувати</button>
          <button type="button" class="btn-admin" data-act="ok">${escapeCell(confirmLabel || "Підтвердити")}</button>
        </div>
      </div>`;
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      if (pickDialog.open) pickDialog.close();
      resolve(val);
    };
    pickDialog.querySelector('[data-act="cancel"]').onclick = () => done(null);
    pickDialog.querySelector('[data-act="ok"]').onclick = () =>
      done({
        periodId: pickDialog.querySelector("#pickPeriodSelect").value,
        checked: !!pickDialog.querySelector("#pickPeriodCheck")?.checked,
      });
    pickDialog.onclose = () => done(null);
    pickDialog.showModal();
  });
}

async function moveRecords(type, ids) {
  if (!ids.length) return;
  if (periodsList.length < 2) {
    window.alert("Спочатку створіть ще один навчальний рік або сесію (кнопка «+» угорі).");
    return;
  }
  const res = await pickPeriodDialog({
    title: ids.length > 1 ? `Перенести записів: ${ids.length}` : "Перенести запис",
    text: "Оберіть навчальний рік і сесію, куди перенести.",
    excludeId: currentPeriodId || "",
    checkboxLabel:
      type === "results" ? "Перенести разом з обліковим записом учня" : "Перенести разом з усіма результатами учня",
    confirmLabel: "Перенести",
  });
  if (!res) return;
  try {
    const r = await fetch("/admin/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, ids, periodId: res.periodId, alsoRelated: res.checked }),
    });
    const data = await r.json();
    if (!r.ok || data.success === false) throw new Error(data.message || "Не вдалося перенести");
    (type === "results" ? selectedResults : selectedStudents).clear();
    await loadPeriods();
    reloadForPeriod();
    refreshBulkBar();
  } catch (err) {
    window.alert(String(err.message || err));
  }
}

/** Масове видалення вибраних записів із плаваючої панелі. */
async function bulkDelete(type, ids) {
  if (!ids.length) return;
  const text =
    type === "results"
      ? `Видалити результати тестування: ${ids.length}? Дію не можна скасувати.`
      : `Видалити облікових записів учнів: ${ids.length}?\nЇх буде деактивовано й прибрано зі списку (результати тестів збережуться).`;
  if (!window.confirm(text)) return;
  const btn = bulkBar && bulkBar.querySelector('[data-act="delete"]');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(type === "results" ? "/admin/results/bulk-delete" : "/admin/students/bulk-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося видалити");
    (type === "results" ? selectedResults : selectedStudents).clear();
    await loadPeriods();
    reloadForPeriod();
    refreshBulkBar();
  } catch (err) {
    window.alert(String(err.message || err));
  } finally {
    if (btn) btn.disabled = false;
  }
}

// --- Плаваюча панель дій над вибраними ---
let bulkBar = null;
function refreshBulkBar() {
  if (!bulkBar) {
    bulkBar = document.createElement("div");
    bulkBar.className = "bulk-bar hidden";
    bulkBar.innerHTML = `
      <span class="bulk-count"></span>
      <button type="button" class="btn-admin" data-act="move">${ICON_MOVE}<span>Перенести</span></button>
      <button type="button" class="delete-btn bulk-delete" data-act="delete">${ICON_TRASH}<span>Видалити</span></button>
      <button type="button" class="btn-admin secondary" data-act="clear">Зняти вибір</button>`;
    document.body.appendChild(bulkBar);
    bulkBar.addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      const ctx = bulkBar.dataset.ctx;
      const set = ctx === "students" ? selectedStudents : selectedResults;
      if (act === "move") moveRecords(ctx, [...set]);
      if (act === "delete") bulkDelete(ctx, [...set]);
      if (act === "clear") {
        set.clear();
        document
          .querySelectorAll(ctx === "students" ? "#studentsBody .row-check" : "#resultsBody .row-check")
          .forEach((c) => (c.checked = false));
        document.querySelectorAll(".row-check-all").forEach((c) => (c.checked = false));
        const sa = document.getElementById("studentsSelectAll");
        if (sa) sa.checked = false;
        refreshBulkBar();
      }
    });
  }
  const section = typeof sectionFromHash === "function" ? sectionFromHash() : "overview";
  const ctx = section === "students" ? "students" : section === "results" ? "results" : "";
  const set = ctx === "students" ? selectedStudents : selectedResults;
  const show = !!ctx && set.size > 0;
  bulkBar.classList.toggle("hidden", !show);
  bulkBar.dataset.ctx = ctx;
  const cnt = bulkBar.querySelector(".bulk-count");
  if (cnt) cnt.textContent = `Вибрано: ${set.size}`;
  syncStudentCardsBtn();
}

// --- Делегування подій таблиці результатів ---
resultsBody?.addEventListener("click", async (e) => {
  const detailsBtn = e.target.closest(".details-btn");
  if (detailsBtn) {
    openStudentDialog(detailsBtn.dataset.sessionId);
    return;
  }
  const delBtn = e.target.closest(".delete-btn");
  if (delBtn) {
    try {
      delBtn.disabled = true;
      await deleteResultRecord(delBtn.dataset.deleteSessionId);
      selectedResults.delete(String(delBtn.dataset.deleteSessionId));
      refreshBulkBar();
    } catch (err) {
      console.error(err);
      alert(err.message || "Не вдалося видалити запис.");
    } finally {
      delBtn.disabled = false;
    }
    return;
  }
  const moveBtn = e.target.closest(".move-btn");
  if (moveBtn) moveRecords("results", [String(moveBtn.dataset.moveSessionId)]);
});

resultsBody?.addEventListener("change", (e) => {
  const c = e.target.closest(".row-check");
  if (!c) return;
  if (c.checked) selectedResults.add(c.dataset.sid);
  else selectedResults.delete(c.dataset.sid);
  refreshBulkBar();
});

resultsHead?.addEventListener("change", (e) => {
  if (!e.target.classList.contains("row-check-all")) return;
  const on = e.target.checked;
  resultsBody.querySelectorAll(".row-check").forEach((c) => {
    c.checked = on;
    if (on) selectedResults.add(c.dataset.sid);
    else selectedResults.delete(c.dataset.sid);
  });
  refreshBulkBar();
});

// --- Делегування подій таблиці учнів ---
studentsBody?.addEventListener("click", (e) => {
  const mv = e.target.closest(".move-btn");
  if (mv) return moveRecords("students", [String(mv.dataset.moveStudentId)]);
  const ed = e.target.closest("[data-edit-student-id]");
  if (ed) {
    const row = allStudents.find((s) => String(s.id) === String(ed.dataset.editStudentId));
    if (row) openStudentAccountDialog(row);
    return;
  }
  const del = e.target.closest("[data-delete-student-id]");
  if (del) deleteStudentAccount(String(del.dataset.deleteStudentId), del);
});
document.getElementById("studentAddBtn")?.addEventListener("click", () => openStudentAccountDialog(null));

// --- Створення / редагування / видалення облікового запису учня ---
const STUDENT_ELECTIVES = [
  ["english", "Англійська мова"],
  ["ukr_literature", "Українська література"],
  ["physics", "Фізика"],
  ["chemistry", "Хімія"],
  ["geography", "Географія"],
  ["biology", "Біологія"],
];
let studentAccountDialog = null;

/** row = null — новий учень; інакше редагування наявного. */
function generateStudentPassword(length = 10) {
  // той самий алфавіт, що й на сервері: без схожих символів (0/o, 1/l/i)
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let s = "";
  for (let i = 0; i < length; i += 1) s += chars[bytes[i] % chars.length];
  return s;
}

function openStudentAccountDialog(row) {
  if (!studentAccountDialog) {
    studentAccountDialog = document.createElement("dialog");
    studentAccountDialog.className = "admin-dialog acc-dialog";
    document.body.appendChild(studentAccountDialog);
  }
  const dlg = studentAccountDialog;
  const isEdit = !!row;
  const val = (v) => (v && v !== "—" ? escapeCell(v).replace(/"/g, "&quot;") : "");
  // у закешованому списку може не бути electiveSlug — тоді визначаємо за назвою предмета
  const currentSlug = isEdit
    ? row.electiveSlug || (STUDENT_ELECTIVES.find(([, label]) => label === row.electiveSubject) || [])[0] || ""
    : "";
  const chips = STUDENT_ELECTIVES.map(
    ([slug, label]) =>
      `<label class="acc-chip"><input type="radio" name="electiveSubject" value="${slug}" required ${
        currentSlug === slug ? "checked" : ""
      } /><span>${escapeCell(label)}</span></label>`
  ).join("");
  const autoHint = isEdit ? "" : 'placeholder="Автоматично"';
  dlg.innerHTML = `
    <form class="acc-form" autocomplete="off" novalidate>
      <header class="acc-head">
        <span class="avatar acc-avatar" aria-hidden="true">?</span>
        <div class="acc-head-text">
          <h3>${isEdit ? "Редагування учня" : "Новий учень"}</h3>
          <p>${isEdit ? "Зміни набудуть чинності одразу після збереження" : "Обліковий запис для входу в тестування"}</p>
        </div>
        <button type="button" class="acc-close" data-act="cancel" aria-label="Закрити">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </header>

      <div class="acc-body">
        <div class="acc-grid">
          <label class="acc-field acc-field--wide">
            <span class="acc-label">Прізвище та ім'я</span>
            <input type="text" name="fullName" maxlength="120" required placeholder="Шевченко Тарас" value="${
              isEdit ? val(row.fullName) : ""
            }" />
          </label>
          <label class="acc-field">
            <span class="acc-label">Клас</span>
            <input type="text" name="className" maxlength="20" required placeholder="11-А" value="${
              isEdit ? val(row.className) : ""
            }" />
          </label>
        </div>

        <fieldset class="acc-fieldset">
          <legend class="acc-label">Предмет за вибором</legend>
          <div class="acc-chips">${chips}</div>
        </fieldset>

        <div class="acc-cred">
          <div class="acc-cred-title">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            Дані для входу
          </div>
          <div class="acc-grid acc-grid--even">
            <label class="acc-field">
              <span class="acc-label">Логін</span>
              <input type="text" name="login" class="acc-mono" maxlength="40" autocomplete="off" spellcheck="false" ${autoHint} value="${
                isEdit ? val(row.login) : ""
              }" />
            </label>
            <label class="acc-field">
              <span class="acc-label">Пароль</span>
              <span class="acc-input-wrap">
                <input type="text" name="password" class="acc-mono" maxlength="64" autocomplete="off" spellcheck="false" ${autoHint} value="${
                isEdit ? val(row.password) : ""
                }" />
                <button type="button" class="acc-gen" data-act="gen" title="Згенерувати новий пароль" aria-label="Згенерувати новий пароль">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
                </button>
              </span>
            </label>
          </div>
          ${isEdit ? "" : '<p class="acc-hint">Порожні поля буде заповнено автоматично: логін виду u00001 і випадковий пароль.</p>'}
        </div>
      </div>

      <footer class="acc-foot">
        <p class="acc-error" role="alert"></p>
        <button type="button" class="btn-admin secondary" data-act="cancel">Скасувати</button>
        <button type="submit" class="btn-admin">${isEdit ? "Зберегти зміни" : "Створити учня"}</button>
      </footer>
    </form>`;

  const form = dlg.querySelector("form");
  const errEl = dlg.querySelector(".acc-error");
  const submitBtn = dlg.querySelector('button[type="submit"]');
  const avatarEl = dlg.querySelector(".acc-avatar");
  const nameInput = form.elements.fullName;

  const refreshAvatar = () => {
    const name = nameInput.value.trim();
    avatarEl.textContent = name ? initials(name) : "?";
    avatarEl.style.setProperty("--h", String(name ? avatarHue(name) : 235));
  };
  refreshAvatar();
  nameInput.addEventListener("input", refreshAvatar);

  form.addEventListener("input", (e) => {
    errEl.textContent = "";
    e.target.closest(".acc-field, .acc-fieldset")?.classList.remove("is-invalid");
  });
  dlg.querySelectorAll('[data-act="cancel"]').forEach((b) => (b.onclick = () => dlg.close()));
  dlg.querySelector('[data-act="gen"]').onclick = () => {
    form.elements.password.value = generateStudentPassword(10);
    form.elements.password.closest(".acc-field").classList.remove("is-invalid");
    errEl.textContent = "";
  };

  /** Підсвічує поле з помилкою і показує текст біля кнопок. */
  const fail = (fieldName, message) => {
    errEl.textContent = message;
    const el = fieldName && form.elements[fieldName];
    const node = el && (el.length && !el.tagName ? el[0] : el);
    if (node) {
      node.closest(".acc-field, .acc-fieldset")?.classList.add("is-invalid");
      node.focus();
    }
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    form.querySelectorAll(".is-invalid").forEach((n) => n.classList.remove("is-invalid"));
    const fd = new FormData(form);
    const body = {
      fullName: String(fd.get("fullName") || "").trim(),
      className: String(fd.get("className") || "").trim(),
      electiveSubject: String(fd.get("electiveSubject") || ""),
      login: String(fd.get("login") || "").trim(),
      password: String(fd.get("password") || ""),
    };
    if (!body.fullName) return fail("fullName", "Вкажіть прізвище та ім'я");
    if (!body.className) return fail("className", "Вкажіть клас");
    if (!body.electiveSubject) return fail("electiveSubject", "Оберіть предмет за вибором");
    if (isEdit && !body.login) return fail("login", "Вкажіть логін");
    if (!isEdit && !body.password) {
      body.password = generateStudentPassword(10);
      form.elements.password.value = body.password;
    }

    submitBtn.disabled = true;
    try {
      const url = isEdit ? `/admin/students/${encodeURIComponent(row.id)}` : withPeriod("/admin/students");
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося зберегти");
      if (!isEdit) window.alert(`Учня створено. Логін: ${body.login || data.student?.login}\nПароль: ${body.password}`);
      dlg.close();
      await loadPeriods();
      reloadForPeriod();
    } catch (err) {
      const msg = String(err.message || err);
      fail(/логін/i.test(msg) ? "login" : /парол/i.test(msg) ? "password" : "", msg);
    } finally {
      submitBtn.disabled = false;
    }
  };
  dlg.showModal();
  nameInput.focus();
}

async function deleteStudentAccount(id, btn) {
  const row = allStudents.find((s) => String(s.id) === id);
  const who = row ? `«${row.fullName}» (логін ${row.login})` : "цього учня";
  if (
    !window.confirm(
      `Видалити обліковий запис ${who}?\nЙого буде деактивовано й прибрано зі списку (результати тестів збережуться).`
    )
  )
    return;
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`/admin/students/${encodeURIComponent(id)}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося видалити");
    selectedStudents.delete(id);
    await loadPeriods();
    reloadForPeriod();
    refreshBulkBar();
  } catch (err) {
    window.alert(String(err.message || err));
    if (btn) btn.disabled = false;
  }
}
studentsBody?.addEventListener("change", (e) => {
  const c = e.target.closest(".row-check");
  if (!c) return;
  if (c.checked) selectedStudents.add(c.dataset.sid);
  else selectedStudents.delete(c.dataset.sid);
  refreshBulkBar();
});
document.getElementById("studentsSelectAll")?.addEventListener("change", (e) => {
  const on = e.target.checked;
  studentsBody.querySelectorAll(".row-check").forEach((c) => {
    c.checked = on;
    if (on) selectedStudents.add(c.dataset.sid);
    else selectedStudents.delete(c.dataset.sid);
  });
  refreshBulkBar();
});

// --- Керування навчальними роками та сесіями ---
let periodsDialog = null;
function renderPeriodsDialog() {
  if (!periodsDialog) {
    periodsDialog = document.createElement("dialog");
    periodsDialog.className = "admin-dialog wide";
    document.body.appendChild(periodsDialog);
    periodsDialog.addEventListener("click", onPeriodsDialogClick);
  }
  const rows = periodsList
    .map(
      (p) => `<tr data-id="${escapeCell(p.id)}">
        <td><strong>${escapeCell(p.year)}</strong></td>
        <td>${escapeCell(p.name)} ${p.isCurrent ? '<span class="chip chip-ok">поточний</span>' : ""}</td>
        <td class="num">${p.students}</td>
        <td class="num">${p.results}</td>
        <td class="actions">
          <button type="button" class="mini-btn" data-act="rename">Змінити</button>
          ${p.isCurrent ? "" : '<button type="button" class="mini-btn" data-act="current">Зробити поточним</button>'}
          <button type="button" class="mini-btn danger" data-act="delete">Видалити</button>
        </td>
      </tr>`
    )
    .join("");
  periodsDialog.innerHTML = `
    <div class="dialog-body">
      <div class="dialog-head">
        <h3>Навчальні роки та сесії</h3>
        <button type="button" class="icon-btn" data-act="close" aria-label="Закрити">✕</button>
      </div>
      <div class="table-scroll dialog-table">
        <table>
          <thead><tr><th>Навчальний рік</th><th>Сесія</th><th>Учнів</th><th>Результатів</th><th>Дії</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5">Періодів ще немає</td></tr>'}</tbody>
        </table>
      </div>
      <div class="dialog-add">
        <h4>Додати</h4>
        <div class="dialog-add-row">
          <input type="text" id="newPeriodYear" placeholder="Навчальний рік, напр. 2026/2027" />
          <input type="text" id="newPeriodName" placeholder="Сесія, напр. Основна сесія" />
          <label class="dialog-check"><input type="checkbox" id="newPeriodCurrent" /> поточний</label>
          <button type="button" class="btn-admin" data-act="add">Додати</button>
        </div>
      </div>
    </div>`;
}

async function periodApi(url, method, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
  return data;
}

async function onPeriodsDialogClick(e) {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const act = btn.dataset.act;
  const id = btn.closest("tr")?.dataset.id;
  const p = id ? periodById(id) : null;
  try {
    if (act === "close") return periodsDialog.close();
    if (act === "add") {
      const year = document.getElementById("newPeriodYear").value.trim();
      const name = document.getElementById("newPeriodName").value.trim();
      await periodApi("/admin/periods", "POST", {
        year,
        name,
        makeCurrent: document.getElementById("newPeriodCurrent").checked,
      });
    } else if (act === "rename" && p) {
      const year = window.prompt("Навчальний рік:", p.year);
      if (!year) return;
      const name = window.prompt("Назва сесії:", p.name);
      if (!name) return;
      await periodApi(`/admin/periods/${encodeURIComponent(p.id)}`, "POST", { year, name });
    } else if (act === "current" && p) {
      await periodApi(`/admin/periods/${encodeURIComponent(p.id)}/current`, "POST");
    } else if (act === "delete" && p) {
      let moveTo = "";
      if (p.students + p.results > 0) {
        periodsDialog.close();
        const pick = await pickPeriodDialog({
          title: `Видалити «${p.year} · ${p.name}»`,
          text: `У періоді учнів: ${p.students}, результатів: ${p.results}. Оберіть період, куди їх перенести перед видаленням.`,
          excludeId: p.id,
          confirmLabel: "Перенести й видалити",
        });
        if (!pick) return openPeriodsManager();
        moveTo = pick.periodId;
      } else if (!window.confirm(`Видалити порожній період «${p.year} · ${p.name}»?`)) {
        return;
      }
      await periodApi(
        `/admin/periods/${encodeURIComponent(p.id)}${moveTo ? "?moveTo=" + encodeURIComponent(moveTo) : ""}`,
        "DELETE"
      );
      if (currentPeriodId === p.id) {
        currentPeriodId = moveTo || "";
        try {
          localStorage.setItem(PERIOD_STORAGE_KEY, currentPeriodId || "all");
        } catch (_) {}
      }
    } else {
      return;
    }
    await loadPeriods();
    reloadForPeriod();
    openPeriodsManager();
  } catch (err) {
    window.alert(String(err.message || err));
  }
}

function openPeriodsManager() {
  renderPeriodsDialog();
  if (!periodsDialog.open) periodsDialog.showModal();
}
document.getElementById("periodManageBtn")?.addEventListener("click", openPeriodsManager);

// Ручне оновлення «з нуля»: наступні ~30 с усі запити йдуть повз кеш
document.getElementById("refreshDataBtn")?.addEventListener("click", async () => {
  freshUntil = Date.now() + 30000;
  await loadPeriods();
  reloadForPeriod();
});

// ===== Попап «Деталі» з інформацією про учня =====
let studentDialog = null;
let studentDialogSid = "";

function normalizeReportForPopup(report) {
  const ua = safeScore(report.subjectResults, "Українська мова");
  const math = safeScore(report.subjectResults, "Математика");
  const hist = safeScore(report.subjectResults, "Історія України");
  const optLegacy = scoreForOptionalSubject(report.subjectResults);
  const num = (v, fb) => (v != null ? Number(v) || 0 : fb);
  const ukr = num(report.ukrScore, ua);
  const mth = num(report.mathScore, math);
  const his = num(report.historyScore, hist);
  const ele = num(report.electiveScore, optLegacy);
  const electiveName = report.electiveSubject && report.electiveSubject !== "—" ? report.electiveSubject : "Предмет за вибором";
  return {
    fullName: report.fullName || `${report.surname || ""} ${report.name || ""}`.trim() || "—",
    subjects: [
      { name: "Українська мова", slug: "ukr_language", score: ukr, max: num(report.ukrMaxScore, 0) },
      { name: "Математика", slug: "math", score: mth, max: num(report.mathMaxScore, 0) },
      { name: "Історія України", slug: "history", score: his, max: num(report.historyMaxScore, 0) },
      { name: electiveName, slug: adminScaleSlugForName(electiveName), score: ele, max: num(report.electiveMaxScore, 0) },
    ],
    total: report.totalScore != null ? Number(report.totalScore) || 0 : ukr + mth + his + ele,
    totalMax: num(report.totalMaxScore, 0),
    variant: report.variant != null ? Number(report.variant) || 1 : 1,
    reviewed: Number(report.manualReviewedCount || 0),
    reviewTotal: Number(report.manualReviewTotal || 0),
  };
}

function durationText(startIso, endIso) {
  const a = new Date(startIso).getTime();
  const b = new Date(endIso).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return "—";
  const mins = Math.round((b - a) / 60000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h} год ${m} хв` : `${m} хв`;
}

function barTier(ratio) {
  return ratio >= 0.75 ? "good" : ratio >= 0.5 ? "mid" : "low";
}

/* --- Шкала 100–200: спільна панель для результатів учня та активних сесій --- */
const ADMIN_SCALE_SUBJECT_SLUGS = {
  "Українська мова": "ukr_language",
  "Математика": "math",
  "Історія України": "history",
  "Англійська мова": "english",
  "Німецька мова": "english",
  "Французька мова": "english",
  "Іспанська мова": "english",
  "Українська література": "ukr_literature",
  "Хімія": "chemistry",
  "Фізика": "physics",
  "Географія": "geography",
  "Біологія": "biology",
};

function adminScaleSlugForName(name) {
  const raw = String(name || "").trim();
  if (!raw) return "";
  if (ADMIN_SCALE_SUBJECT_SLUGS[raw]) return ADMIN_SCALE_SUBJECT_SLUGS[raw];
  const lower = raw.toLowerCase();
  if (lower.includes("англій") || lower.includes("німець") || lower.includes("француз") || lower.includes("іспан")) {
    return "english";
  }
  return "";
}

function adminScaleSubjects(list) {
  const SCALE = window.NmtScale;
  if (!SCALE) return [];
  return (Array.isArray(list) ? list : [])
    .map((s) => {
      const name = String((s && (s.name || s.subject)) || "").trim();
      const slug = String((s && s.slug) || "").trim() || adminScaleSlugForName(name);
      const rawScore = s && s.score != null ? s.score : s && s.testScore;
      const rawMax = s && s.maxScore != null ? s.maxScore : s && s.max;
      return {
        name: name || slug,
        slug,
        score: Number(rawScore) || 0,
        maxScore: Number(rawMax) || 0,
      };
    })
    .filter((s) => s.slug && SCALE.rowsFor(s.slug));
}

let adminScaleState = { subjects: [], slug: "", annulled: false, title: "" };

function adminScaleDialogEl() {
  return document.getElementById("adminScaleDialog");
}

function closeAdminScale() {
  const dialog = adminScaleDialogEl();
  if (dialog && dialog.open) dialog.close();
}

function openAdminScale(subjects, annulled, title) {
  const list = adminScaleSubjects(subjects);
  if (!list.length) return;
  adminScaleState = { subjects: list, slug: list[0].slug, annulled: !!annulled, title: String(title || "") };
  renderAdminScale();
  const dialog = adminScaleDialogEl();
  if (dialog && !dialog.open) dialog.showModal();
}

/** Конвертація бала учня; null — нижче мінімуму або тестування анульовано. */
function adminScaleConversion(subject, annulled) {
  const SCALE = window.NmtScale;
  if (!SCALE || !subject || annulled) return null;
  return SCALE.convert(subject.slug, subject.score);
}

/** Компактний переклад бала для рядків таблиць: «→ 167», «<100» або «—». */
function adminScaleInline(slug, score, annulled, cls) {
  const SCALE = window.NmtScale;
  if (!SCALE || !slug || !SCALE.rowsFor(slug)) return "";
  const className = cls || "subj-scale";
  if (annulled) return `<span class="${className} muted" title="Тестування анульовано">—</span>`;
  const conv = SCALE.convert(slug, score);
  if (conv == null) {
    return `<span class="${className} muted" title="Нижче мінімуму для 100 балів">&lt;100</span>`;
  }
  return `<span class="${className}" title="Бал за шкалою 100–200">→ ${conv}</span>`;
}

function renderAdminScale() {
  const SCALE = window.NmtScale;
  const dialog = adminScaleDialogEl();
  if (!dialog || !SCALE) return;
  const list = adminScaleState.subjects;
  if (!list.length) return;
  const selected = list.find((s) => s.slug === adminScaleState.slug) || list[0];
  adminScaleState.slug = selected.slug;
  const annulled = adminScaleState.annulled;

  const sub = document.getElementById("adminScaleSub");
  if (sub) {
    sub.textContent = adminScaleState.title
      ? `${adminScaleState.title} · НМТ-2026`
      : "Переведення тестових балів НМТ-2026";
  }

  const your = document.getElementById("adminScaleYour");
  if (your) {
    your.innerHTML = list
      .map((s) => {
        const conv = adminScaleConversion(s, annulled);
        const out = annulled ? "—" : conv == null ? "нижче 100" : String(conv);
        return `<button type="button" class="adm-scale-your-row ${s.slug === selected.slug ? "active" : ""}" data-admin-scale-slug="${escapeAttr(
          s.slug
        )}">
          <span class="adm-scale-name">${escapeCell(s.name)}</span>
          <span class="adm-scale-score">${escapeCell(String(s.score))}<span class="arrow">→</span><b>${escapeCell(
          out
        )}</b></span>
        </button>`;
      })
      .join("");
  }

  const rows = SCALE.rowsFor(selected.slug) || [];
  const min = SCALE.minFor(selected.slug);
  const testScore = Math.round(Number(selected.score) || 0);
  const conv = adminScaleConversion(selected, annulled);
  const result = document.getElementById("adminScaleResult");
  if (result) {
    if (annulled) {
      result.className = "adm-scale-result empty";
      result.innerHTML = `<span class="adm-scale-result-label">Результат</span>
        <span class="adm-scale-result-value">Тестування анульовано — бали не нараховуються.</span>`;
    } else if (conv == null) {
      result.className = "adm-scale-result empty";
      result.innerHTML = `<span class="adm-scale-result-label">Результат учня</span>
        <span class="adm-scale-result-value">${escapeCell(String(testScore))} тестових — нижче мінімуму (${min})</span>
        <span class="adm-scale-result-note">Бал за шкалою 100–200 не нараховується.</span>`;
    } else {
      result.className = "adm-scale-result";
      result.innerHTML = `<span class="adm-scale-result-label">Результат учня</span>
        <span class="adm-scale-result-value">${escapeCell(String(testScore))}<span class="arrow">→</span>${conv}</span>
        <span class="adm-scale-result-note">тестовий бал → шкала 100–200</span>`;
    }
  }

  const isYou = (test) => !annulled && test === testScore;
  const table = document.getElementById("adminScaleTable");
  if (table) {
    table.innerHTML = `<caption>${escapeCell(selected.name)}</caption>
      <thead><tr><th>Тестовий бал</th><th>Бал 100–200</th></tr></thead>
      <tbody>${rows
        .map(([test, value]) => `<tr class="${isYou(test) ? "is-you" : ""}"><td>${test}</td><td>${value}</td></tr>`)
        .join("")}</tbody>`;
  }

  const note = document.getElementById("adminScaleNote");
  if (note) {
    note.textContent =
      SCALE.normalizeSlug(selected.slug) === "foreign"
        ? `Таблиця спільна для всіх іноземних мов. Мінімум для 100 балів — ${min} тестових.`
        : `Мінімум для 100 балів — ${min} тестових.`;
  }
  const source = document.getElementById("adminScaleSource");
  if (source) source.href = SCALE.SOURCE_URL;
}

document.getElementById("adminScaleDialog")?.addEventListener("click", (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close();
});
document.getElementById("adminScaleClose")?.addEventListener("click", closeAdminScale);
document.getElementById("adminScaleYour")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-admin-scale-slug]");
  if (!btn) return;
  adminScaleState.slug = btn.dataset.adminScaleSlug || "";
  renderAdminScale();
});

function renderStudentDialogHeader(report) {
  const d = normalizeReportForPopup(report);
  const annulled = isAnnulledStatus(report.status);
  const pct = d.totalMax > 0 ? Math.round((d.total / d.totalMax) * 100) : 0;
  const revPct = d.reviewTotal > 0 ? Math.round((d.reviewed / d.reviewTotal) * 100) : 0;
  const period = periodById(report.periodId);
  const subjectsHtml = d.subjects
    .map((s) => {
      const r = s.max > 0 ? s.score / s.max : 0;
      const scaleHtml = adminScaleInline(s.slug, s.score, annulled, "subj-scale");
      return `<div class="subj">
        <div class="subj-top"><span>${escapeCell(s.name)}</span><span class="subj-score">${scorePill(
        s.score,
        s.max
      )}${scaleHtml}</span></div>
        <div class="bar"><span class="bar-${barTier(r)}" style="width:${Math.round(r * 100)}%"></span></div>
      </div>`;
    })
    .join("");
  return `
    <div class="stu-head">
      <span class="avatar xl" style="--h:${avatarHue(d.fullName)}">${escapeCell(initials(d.fullName))}</span>
      <div class="stu-title">
        <h3>${escapeCell(d.fullName)}</h3>
        <div class="stu-sub">${escapeCell(report.className || "—")} клас · <code class="pw">${escapeCell(report.login || "—")}</code></div>
        <div class="stu-chips">
          ${sessionStatusBadge(report.status || "—")}
          <span class="chip">Варіант ${d.variant}</span>
          ${report.computerNumber ? `<span class="chip chip-soft">🖥️ ПК № ${escapeCell(report.computerNumber)}</span>` : ""}
          ${report.electiveSubject && report.electiveSubject !== "—" ? `<span class="chip">${escapeCell(report.electiveSubject)}</span>` : ""}
          ${period ? `<span class="chip chip-soft">${escapeCell(period.year)} · ${escapeCell(period.name)}</span>` : ""}
        </div>
      </div>
      <button type="button" class="icon-btn" data-act="close" aria-label="Закрити">✕</button>
    </div>

    <div class="stu-stats">
      <div class="stu-card ${annulled ? "is-annulled" : ""}">
        <div class="stu-card-label">Загальний бал</div>
        <div class="stu-card-value">${escapeCell(String(d.total))}<small> / ${escapeCell(String(d.totalMax || "—"))}</small></div>
        <div class="bar big"><span class="bar-${barTier(d.totalMax > 0 ? d.total / d.totalMax : 0)}" style="width:${pct}%"></span></div>
        <div class="stu-card-note">${d.totalMax > 0 ? pct + " %" : "—"}${annulled ? " · анульовано" : ""}</div>
      </div>
      <div class="stu-card">
        <div class="stu-card-label">Ручна перевірка</div>
        <div class="stu-card-value">${d.reviewTotal > 0 ? `${d.reviewed}<small> / ${d.reviewTotal}</small>` : "—"}</div>
        <div class="bar big"><span class="bar-${revPct >= 100 ? "good" : revPct > 0 ? "mid" : "low"}" style="width:${revPct}%"></span></div>
        <div class="stu-card-note">${revPct >= 100 ? "Перевірено повністю" : d.reviewTotal > 0 ? "Є неперевірені відповіді" : "—"}</div>
      </div>
      <div class="stu-card">
        <div class="stu-card-label">Тривалість</div>
        <div class="stu-card-value sm">${escapeCell(durationText(report.startedAt, report.finishedAt))}</div>
        <div class="stu-card-note">Старт: ${escapeCell(formatDate(report.startedAt))}</div>
        <div class="stu-card-note">Фініш: ${escapeCell(formatDate(report.finishedAt))}</div>
      </div>
    </div>

    <div class="stu-section-head">
      <h4 class="stu-h">Бали за предметами</h4>
      <button type="button" class="btn-admin secondary small" data-act="scale">Шкала 100–200</button>
    </div>
    <div class="subjects">${subjectsHtml}</div>`;
}

function openStudentDialog(sessionId) {
  const sid = String(sessionId || "");
  const report = resultsAll.find((r) => String(r.sessionId) === sid);
  if (!report) return;
  if (!studentDialog) {
    studentDialog = document.createElement("dialog");
    studentDialog.className = "admin-dialog wide student-dialog";
    document.body.appendChild(studentDialog);
    studentDialog.addEventListener("click", onStudentDialogClick);
    studentDialog.addEventListener("close", () => {
      studentDialogSid = "";
    });
  }
  studentDialogSid = sid;
  studentDialog.innerHTML = `
    <div class="dialog-body stu-body">
      <section id="stuHeaderBox" class="stu-section">${renderStudentDialogHeader(report)}</section>
      <section class="stu-section">
        <div class="stu-section-head">
          <h4 class="stu-h">Відповіді учня</h4>
          <button type="button" class="btn-admin secondary" data-act="manual">Ручна перевірка</button>
        </div>
        <div id="stuAnswers" class="stu-answers"><div class="hint">Завантаження відповідей...</div></div>
        <div id="stuManual" class="stu-answers hidden"></div>
      </section>
      <div class="stu-actions">
        <button type="button" class="move-btn" data-act="move">${ICON_MOVE}<span>Перенести</span></button>
        <button type="button" class="delete-btn" data-act="delete">${ICON_TRASH}<span>Видалити</span></button>
        <span class="stu-actions-gap"></span>
        <button type="button" class="btn-admin secondary" data-act="close">Закрити</button>
      </div>
    </div>`;
  if (!studentDialog.open) studentDialog.showModal();
  loadPopupAnswers(sid);
}

/** Відповіді одразу при відкритті попапа. */
async function loadPopupAnswers(sid, useCache) {
  const box = document.getElementById("stuAnswers");
  if (!box) return;
  try {
    const cached = useCache ? sessionDetailsCache.get(sid) : null;
    const answers = Array.isArray(cached) && cached.length ? cached : await fetchSessionDetails(sid);
    if (studentDialogSid !== sid) return; // попап вже закрили / відкрили іншого
    popupAnswersState = { sid, answers, subject: "", onlyWrong: false };
    renderPopupAnswers();
  } catch (err) {
    console.error(err);
    box.innerHTML = `<div class="hint">Не вдалося завантажити відповіді.</div>`;
  }
}

let popupAnswersState = { sid: "", answers: [], subject: "", onlyWrong: false };

function answerMark(status) {
  if (status === "правильно") return `<span class="mark mark-ok" title="Правильно">✓</span>`;
  if (status === "неправильно") return `<span class="mark mark-bad" title="Неправильно">✕</span>`;
  return `<span class="mark mark-none" title="Без відповіді">—</span>`;
}

function renderPopupAnswers() {
  const box = document.getElementById("stuAnswers");
  if (!box) return;
  const { answers, onlyWrong } = popupAnswersState;
  if (!answers.length) {
    box.innerHTML = `<div class="hint">Немає деталізації відповідей.</div>`;
    return;
  }
  const ok = answers.filter((a) => a.status === "правильно").length;
  const bad = answers.filter((a) => a.status === "неправильно").length;
  const none = answers.length - ok - bad;

  // предмети у порядку появи; кожному — дві підколонки: «№» і «результат»
  const bySubject = new Map();
  answers.forEach((a) => {
    const key = String(a.subject || "—");
    if (!bySubject.has(key)) bySubject.set(key, []);
    bySubject.get(key).push(a);
  });
  const subjects = [...bySubject.entries()].map(([name, items]) => ({
    name,
    total: items.length,
    ok: items.filter((a) => a.status === "правильно").length,
    shown: onlyWrong ? items.filter((a) => a.status !== "правильно") : items,
  }));
  const maxRows = Math.max(0, ...subjects.map((s) => s.shown.length));

  // один рядок шапки: «№» + по колонці на кожен предмет
  const head = subjects
    .map((s) => {
      const ratio = s.total ? s.ok / s.total : 0;
      return `<th class="mx-subj">
        <div class="mx-subj-name">${escapeCell(s.name)}</div>
        <div class="mx-subj-score"><b>${s.ok}</b> / ${s.total}</div>
        <div class="bar"><span class="bar-${barTier(ratio)}" style="width:${Math.round(ratio * 100)}%"></span></div>
      </th>`;
    })
    .join("");

  // загальна нумерація рядків; клітинку з результатом можна натиснути, щоб побачити питання
  let body = "";
  for (let i = 0; i < maxRows; i += 1) {
    body += `<tr><td class="mx-num">${i + 1}</td>`;
    subjects.forEach((s) => {
      const a = s.shown[i];
      if (!a) {
        body += `<td class="mx-empty"></td>`;
        return;
      }
      const st = a.status === "правильно" ? "ok" : a.status === "неправильно" ? "bad" : "none";
      const sym = st === "ok" ? "✓" : st === "bad" ? "✕" : "—";
      body += `<td class="res-cell res-${st} res-click" data-qid="${escapeCell(String(a.questionId))}" title="${escapeCell(
        String(a.status || "")
      )} — натисніть, щоб побачити питання">${sym}</td>`;
    });
    body += "</tr>";
  }
  if (!maxRows) body = `<tr><td colspan="${subjects.length + 1}" class="qempty">Помилок немає 🎉</td></tr>`;

  box.innerHTML = `
    <div class="ans-summary">
      <span class="sum sum-ok">✓ Правильно <b>${ok}</b></span>
      <span class="sum sum-bad">✕ Неправильно <b>${bad}</b></span>
      <span class="sum sum-none">— Без відповіді <b>${none}</b></span>
      <label class="dialog-check ans-wrong"><input type="checkbox" id="ansOnlyWrong" ${onlyWrong ? "checked" : ""} /> лише помилки</label>
    </div>
    <div class="matrix-wrap">
      <table class="matrix-table">
        <thead><tr><th class="mx-num-h">№</th>${head}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

// ===== Показ питання (HTML з банку) =====
const HTML_TAG_RE = /<\/?[a-z][\s\S]*?>/i;

/** Видаляє небезпечні елементи/атрибути з HTML банку питань перед вставкою. */
function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
  doc.querySelectorAll("script,style,iframe,object,embed,link,meta,base,form,input,button,textarea,select").forEach((n) => n.remove());
  doc.body.querySelectorAll("*").forEach((el) => {
    [...el.attributes].forEach((attr) => {
      const name = attr.name.toLowerCase();
      const val = String(attr.value || "").trim().toLowerCase();
      if (name.startsWith("on") || name === "srcdoc") el.removeAttribute(attr.name);
      else if ((name === "href" || name === "src" || name === "xlink:href") && /^(javascript|data:text\/html|vbscript)/.test(val)) {
        el.removeAttribute(attr.name);
      }
    });
    if (el.tagName === "A") {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer");
    }
  });
  return doc.body.innerHTML;
}

/** Текст з банку: якщо там HTML — рендеримо (очищений), інакше екрануємо зі збереженням переносів. */
function richText(value) {
  const s = String(value ?? "");
  if (!s.trim()) return "";
  if (HTML_TAG_RE.test(s) || /&[a-z]+;|&#\d+;/i.test(s)) return sanitizeHtml(s);
  return escapeCell(s).replace(/\n/g, "<br>");
}

function imgUrl(p) {
  const s = String(p || "").trim();
  if (!s) return "";
  if (/^(https?:)?\/\//i.test(s) || s.startsWith("/") || s.startsWith("data:image/")) return s;
  return "/" + s.replace(/^\.?\//, "");
}

function optionHtml(o) {
  const parts = [];
  const body = o.html || o.text;
  if (body) parts.push(`<span class="opt-text">${richText(body)}</span>`);
  if (o.image) parts.push(`<img class="opt-img" src="${escapeCell(imgUrl(o.image))}" alt="" loading="lazy" />`);
  return parts.join("") || "—";
}

function tokensOf(s) {
  return String(s ?? "")
    .split(/[\s,;]+/)
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);
}

function renderOptionList(title, list, correctAnswer, userAnswer) {
  if (!Array.isArray(list) || !list.length) return "";
  const correct = new Set(tokensOf(correctAnswer));
  const user = new Set(tokensOf(userAnswer));
  const items = list
    .map((o) => {
      const key = String(o.key || "").toUpperCase();
      const isCorrect = key && correct.has(key);
      const isUser = key && user.has(key);
      return `<li class="opt ${isCorrect ? "opt-correct" : ""} ${isUser ? "opt-user" : ""}">
        <span class="opt-key">${escapeCell(o.key || "•")}</span>
        <span class="opt-body">${optionHtml(o)}</span>
        ${isUser ? '<span class="opt-tag">відповідь учня</span>' : ""}
        ${isCorrect ? '<span class="opt-tag opt-tag-ok">правильна</span>' : ""}
      </li>`;
    })
    .join("");
  return `<div class="qd-block"><div class="qd-label">${escapeCell(title)}</div><ul class="opt-list">${items}</ul></div>`;
}

/** Повний вигляд питання: умова (HTML), картинки, варіанти. */
function renderQuestionBody(a) {
  const stem = richText(a.questionHtml || a.question);
  const after = richText(a.afterHtml);
  const instruction = richText(a.instructionHtml);
  const images = (a.images || [])
    .map((p) => `<img class="qd-img" src="${escapeCell(imgUrl(p))}" alt="" loading="lazy" />`)
    .join("");
  return `
    <div class="qd-block">
      <div class="qd-label">Питання</div>
      <div class="qd-text rich">
        ${instruction ? `<div class="qd-instruction">${instruction}</div>` : ""}
        ${stem || "—"}
        ${images ? `<div class="qd-images">${images}</div>` : ""}
        ${after ? `<div>${after}</div>` : ""}
      </div>
    </div>
    ${renderOptionList("Варіанти", a.options, a.correctAnswer, a.userAnswer)}
    ${renderOptionList("Ліва колонка", a.leftItems)}
    ${renderOptionList("Права колонка", a.rightItems)}
    ${renderOptionList("Елементи", a.items)}`;
}

// --- Інформація про питання (клік на номер) ---
let questionDialog = null;
function openQuestionDialog(qid) {
  const a = popupAnswersState.answers.find((x) => String(x.questionId) === String(qid));
  if (!a) return;
  if (!questionDialog) {
    questionDialog = document.createElement("dialog");
    questionDialog.className = "admin-dialog question-dialog";
    document.body.appendChild(questionDialog);
    questionDialog.addEventListener("click", (e) => {
      const g = e.target.closest("[data-grade]");
      if (g) return gradeFromQuestionDialog(g);
      if (e.target.closest("[data-act='qclose']") || e.target === questionDialog) questionDialog.close();
    });
  }
  const st = a.status === "правильно" ? "ok" : a.status === "неправильно" ? "bad" : "none";
  const pairs = Array.isArray(a.matchPairs) && a.matchPairs.length
    ? `<table class="pairs"><thead><tr><th>Пункт</th><th>Відповідь учня</th><th>Правильно</th><th></th></tr></thead><tbody>${a.matchPairs
        .map(
          (p) =>
            `<tr><td>${escapeCell(p.key)}</td><td>${escapeCell(String(p.userValue ?? "—"))}</td><td>${escapeCell(
              String(p.correctValue ?? "—")
            )}</td><td>${p.correct ? '<span class="mark mark-ok">✓</span>' : '<span class="mark mark-bad">✕</span>'}</td></tr>`
        )
        .join("")}</tbody></table>`
    : "";
  questionDialog.innerHTML = `
    <div class="dialog-body qd-body">
      <div class="dialog-head">
        <h3>Питання № ${escapeCell(String(a.questionNumber ?? "?"))} ${answerMark(a.status)}</h3>
        <button type="button" class="icon-btn" data-act="qclose" aria-label="Закрити">✕</button>
      </div>
      <div class="stu-chips">
        <span class="chip">${escapeCell(String(a.subject || "—"))}</span>
        ${a.type ? `<span class="chip chip-soft">Тип: ${escapeCell(a.type)}</span>` : ""}
        <span class="chip ${st === "ok" ? "chip-ok" : st === "bad" ? "chip-bad" : "chip-soft"}">${escapeCell(a.status || "—")}</span>
        ${a.reviewed ? '<span class="chip chip-soft">перевірено вручну</span>' : ""}
        <span class="chip chip-soft">ID: ${escapeCell(String(a.questionId))}</span>
      </div>
      ${renderQuestionBody(a)}
      <div class="qd-answers">
        <div class="qd-block"><div class="qd-label">Відповідь учня</div><div class="qd-ans ${st}">${escapeCell(String(a.userAnswer ?? "—"))}</div></div>
        <div class="qd-block"><div class="qd-label">Правильна відповідь</div><div class="qd-ans ok">${escapeCell(String(a.correctAnswer ?? "—"))}</div></div>
      </div>
      ${pairs}
      <div class="qd-grade">
        <div class="qd-label">Оцінка питання</div>
        <div class="qd-grade-btns">
          <button type="button" class="grade-act grade-act-ok" data-grade="correct" data-qid="${escapeCell(String(a.questionId))}">✓ Зарахувати</button>
          <button type="button" class="grade-act grade-act-bad" data-grade="incorrect" data-qid="${escapeCell(String(a.questionId))}">✕ Відняти</button>
          <button type="button" class="grade-act grade-act-clear" data-grade="clear" data-qid="${escapeCell(String(a.questionId))}">⟲ Обнулити відповідь</button>
        </div>
        <div class="qd-grade-note" id="qdGradeNote"></div>
      </div>
      <div class="dialog-actions"><button type="button" class="btn-admin secondary" data-act="qclose">Закрити</button></div>
    </div>`;
  if (!questionDialog.open) questionDialog.showModal();
}

/** Зарахувати / відняти / обнулити відповідь на питання прямо з вікна питання. */
async function gradeFromQuestionDialog(btn) {
  const mark = btn.dataset.grade;
  const qid = btn.dataset.qid;
  const sid = studentDialogSid;
  if (!sid || !qid) return;
  const labels = { correct: "зараховано", incorrect: "відніто бали", clear: "відповідь обнулено" };
  if (mark === "clear" && !window.confirm("Обнулити відповідь учня на це питання? Воно вважатиметься без відповіді.")) return;
  const note = document.getElementById("qdGradeNote");
  const buttons = questionDialog.querySelectorAll("[data-grade]");
  buttons.forEach((b) => (b.disabled = true));
  if (note) note.textContent = "Збереження…";
  try {
    const answers = await gradeQuestionForStudent(sid, qid, mark);
    popupAnswersState.answers = answers;
    renderPopupAnswers(); // таблиця під вікном оновлюється одразу
    openQuestionDialog(qid); // перемалювати вікно питання з новим статусом
    const n2 = document.getElementById("qdGradeNote");
    if (n2) n2.textContent = `Готово: ${labels[mark] || "оновлено"}.`;
    loadAdminResults(); // оновити бали у списку; шапка попапа оновиться сама
  } catch (err) {
    console.error(err);
    if (note) note.textContent = "";
    window.alert(String(err.message || err));
    buttons.forEach((b) => (b.disabled = false));
  }
}

/** Після перезавантаження списку (наприклад, після ручної оцінки) оновлюємо шапку попапа. */
function refreshStudentDialogHeader() {
  if (!studentDialog || !studentDialog.open || !studentDialogSid) return;
  const report = resultsAll.find((r) => String(r.sessionId) === studentDialogSid);
  const box = document.getElementById("stuHeaderBox");
  if (report && box) box.innerHTML = renderStudentDialogHeader(report);
}

async function onStudentDialogClick(e) {
  const qbtn = e.target.closest("[data-qid]");
  if (qbtn) return openQuestionDialog(qbtn.dataset.qid);
  const tab = e.target.closest(".tab");
  if (tab) {
    popupAnswersState.subject = tab.dataset.subj || "";
    return renderPopupAnswers();
  }
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const act = btn.dataset.act;
  const sid = studentDialogSid;
  if (act === "close") return studentDialog.close();
  if (act === "scale") {
    const report = resultsAll.find((r) => String(r.sessionId) === sid);
    if (report) {
      const data = normalizeReportForPopup(report);
      openAdminScale(data.subjects, isAnnulledStatus(report.status), data.fullName);
    }
    return;
  }
  if (act === "move") {
    studentDialog.close();
    return moveRecords("results", [sid]);
  }
  if (act === "delete") {
    try {
      await deleteResultRecord(sid);
      selectedResults.delete(sid);
      refreshBulkBar();
      studentDialog.close();
    } catch (err) {
      window.alert(String(err.message || err));
    }
    return;
  }
  if (act === "manual") {
    const box = document.getElementById("stuManual");
    if (!box) return;
    if (!box.classList.contains("hidden")) {
      box.classList.add("hidden");
      btn.textContent = "Ручна перевірка";
      loadPopupAnswers(sid); // оновлюємо огляд після можливих змін оцінок
      return;
    }
    box.classList.remove("hidden");
    btn.textContent = "Сховати ручну перевірку";
    box.innerHTML = `<div class="hint">Завантаження...</div>`;
    try {
      renderDetailsContent(box, sid, await fetchSessionDetails(sid));
    } catch (err) {
      console.error(err);
      box.innerHTML = `<div class="hint">Не вдалося завантажити.</div>`;
    }
  }
}

document.addEventListener("change", (e) => {
  if (e.target && e.target.id === "ansOnlyWrong") {
    popupAnswersState.onlyWrong = e.target.checked;
    renderPopupAnswers();
  }
});

// ===== Комп'ютери кабінету =====
let pcList = [];
let pcLoading = false;
let pcTimer = null;
let pcRefreshTimer = null;

const pcGrid = document.getElementById("pcGrid");
const pcStatus = document.getElementById("pcStatus");
const pcStatsBox = document.getElementById("pcStats");

function pcAgo(iso) {
  if (!iso) return "ніколи";
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const s = Math.floor(diff / 1000);
  if (s < 10) return "щойно";
  if (s < 60) return `${s} с тому`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} хв тому`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} год тому`;
  return `${Math.floor(h / 24)} дн тому`;
}

function pcBrowser(ua) {
  const s = String(ua || "");
  if (!s) return "—";
  const os = /Windows/i.test(s) ? "Windows" : /Android/i.test(s) ? "Android" : /Mac OS/i.test(s) ? "macOS" : /Linux/i.test(s) ? "Linux" : "";
  const br = /Edg\//.test(s) ? "Edge" : /OPR\//.test(s) ? "Opera" : /Chrome\//.test(s) ? "Chrome" : /Firefox\//.test(s) ? "Firefox" : /Safari\//.test(s) ? "Safari" : "";
  return [br, os].filter(Boolean).join(" · ") || "—";
}

function pcState(c) {
  if (c.blocked) return "blocked";
  if (c.session) return c.session.paused ? "paused" : "test";
  if (c.annulled) return "annulled";
  return pcIsOnline(c) ? "online" : "offline";
}

const PC_STATE_LABEL = { blocked: "Заблоковано", test: "Проходить тест", paused: "Сесію призупинено", annulled: "Тест анульовано", online: "На зв’язку", offline: "Не на зв’язку" };

// --- групи комп'ютерів ---
let pcGroups = []; // [{ id, name }]

function pcGroupName(id) {
  const g = id ? pcGroups.find((x) => x.id === id) : null;
  return g ? g.name : "";
}

function pcFillGroupSelect(sel, firstLabel, withNone) {
  if (!sel) return;
  const keep = sel.value;
  sel.innerHTML =
    `<option value="">${firstLabel}</option>` +
    (withNone ? '<option value="none">Без групи</option>' : "") +
    pcGroups.map((g) => `<option value="${escapeCell(g.id)}">${escapeCell(g.name)}</option>`).join("");
  sel.value = [...sel.options].some((o) => o.value === keep) ? keep : "";
}

/** Список груп (чипи), фільтр у «Комп'ютерах» і вибір групи для таймера. */
function renderPcGroups() {
  const box = document.getElementById("pcGroupList");
  if (box) {
    box.innerHTML = pcGroups
      .map((g) => {
        const n = pcList.filter((c) => c.groupId === g.id).length;
        return `<span class="pc-group-chip" data-gid="${escapeCell(g.id)}">${escapeCell(g.name)} <small>${n}</small>
          <button type="button" data-gact="rename" title="Перейменувати" aria-label="Перейменувати">✎</button>
          <button type="button" data-gact="delete" title="Видалити групу" aria-label="Видалити">✕</button></span>`;
      })
      .join("");
  }
  pcFillGroupSelect(document.getElementById("pcGroupFilter"), "Усі групи", true);
  pcFillGroupSelect(document.getElementById("setTimerGroup"), "Усі групи", false);
}

async function loadPcGroups() {
  try {
    const res = await fetch("/admin/computer-groups");
    const data = await res.json();
    if (res.ok && Array.isArray(data.groups)) {
      pcGroups = data.groups;
      renderPcGroups();
    }
  } catch (_) {}
}

function pcFiltered() {
  const q = String(document.getElementById("pcSearch")?.value || "").trim().toLowerCase();
  const f = String(document.getElementById("pcFilter")?.value || "");
  const gf = String(document.getElementById("pcGroupFilter")?.value || "");
  return pcList.filter((c) => {
    const st = pcState(c);
    if (gf === "none" ? !!pcGroupName(c.groupId) : gf && c.groupId !== gf) return false;
    if (f === "online" && !(pcIsOnline(c) || c.session)) return false;
    if (f === "test" && st !== "test") return false;
    if (f === "blocked" && !c.blocked) return false;
    if (f === "offline" && (pcIsOnline(c) || c.session)) return false;
    if (q) {
      const hay = `${c.number} ${pcGroupName(c.groupId)} ${c.note} ${c.lastLogin} ${c.lastUserName} ${c.session ? c.session.fullName + " " + c.session.login : ""}`.toLowerCase();
      if (!q.split(/\s+/).every((t) => hay.includes(t))) return false;
    }
    return true;
  });
}

function renderComputers() {
  if (!pcGrid) return;
  const total = pcList.length;
  const online = pcList.filter((c) => pcIsOnline(c) || c.session).length;
  const inTest = pcList.filter((c) => c.session).length;
  const blocked = pcList.filter((c) => c.blocked).length;
  if (pcStatsBox) {
    pcStatsBox.innerHTML = `
      <div class="pc-stat"><span>Усього</span><b>${total}</b></div>
      <div class="pc-stat ok"><span>На зв’язку</span><b>${online}</b></div>
      <div class="pc-stat test"><span>Проходять тест</span><b>${inTest}</b></div>
      <div class="pc-stat bad"><span>Заблоковані</span><b>${blocked}</b></div>`;
  }
  const list = pcFiltered();
  if (pcStatus) pcStatus.textContent = total ? `Показано: ${list.length} з ${total}` : "Комп’ютерів ще немає. Вони з’являться, коли учні введуть номер на сторінці входу.";
  pcGrid.innerHTML = list
    .map((c) => {
      const st = pcState(c);
      const s = c.session;
      const pct = s ? s.progress : 0;
      // порушення повноекранного режиму: попередження в активній сесії або вже анульований тест
      const an = !s && c.annulled ? c.annulled : null;
      const warned = !!s && Number(s.violations) > 0;
      const viol = warned
        ? `<div class="pc-viol">⚠ Попереджень за вихід з повноекранного режиму: ${Number(s.violations)}</div>`
        : an
        ? `<div class="pc-viol bad">⛔ Тест анульовано за виходи з повноекранного режиму</div>`
        : "";
      const who = s
        ? `<div class="pc-who"><strong>${escapeCell(s.fullName || s.login)}</strong><span>${escapeCell(s.className || "")} · ${escapeCell(s.login)}</span></div>
           <div class="pc-prog"><div class="progress-bar"><div class="progress-fill" style="width:${pct}%">${pct > 12 ? pct + "%" : ""}</div></div><span>${s.answeredCount}/${s.totalQuestions} · блок ${s.currentBlock}${s.inBreak ? " · перерва" : ""}${s.paused ? " · пауза" : ""}</span></div>`
        : an
        ? `<div class="pc-who"><strong>${escapeCell(an.fullName || an.login)}</strong><span>${escapeCell(an.className || "")} · ${escapeCell(an.login)}</span></div>`
        : c.lastUserName || c.lastLogin
        ? `<div class="pc-who muted"><strong>${escapeCell(c.lastUserName || c.lastLogin)}</strong><span>останній вхід · ${escapeCell(c.lastLogin)}</span></div>`
        : `<div class="pc-who muted"><span>Ще ніхто не входив</span></div>`;
      return `<article class="pc-card pc-${st}" data-id="${escapeCell(c.id)}">
        <header class="pc-head">
          <div class="pc-num">${escapeCell(c.number)}</div>
          <span class="pc-state pc-state-${st}">${PC_STATE_LABEL[st]}</span>
        </header>
        ${who}
        ${viol}
        ${c.note ? `<div class="pc-note">📝 ${escapeCell(c.note)}</div>` : ""}
        <div class="pc-meta">
          <span title="Остання активність">⏱ ${escapeCell(pcAgo(c.lastSeenAt))}</span>
          <span title="IP-адреса">🌐 ${escapeCell(c.lastIp || "—")}</span>
          <span title="Браузер">💻 ${escapeCell(pcBrowser(c.lastUserAgent))}</span>
        </div>
        <select class="pc-group-sel" data-group-sel title="Група комп’ютера" aria-label="Група комп’ютера">
          <option value="">Без групи</option>
          ${pcGroups.map((g) => `<option value="${escapeCell(g.id)}"${g.id === c.groupId ? " selected" : ""}>${escapeCell(g.name)}</option>`).join("")}
        </select>
        <div class="pc-actions">
          <button type="button" class="pc-act ${c.blocked ? "pc-act-ok" : "pc-act-bad"}" data-act="block">${c.blocked ? "🔓 Розблокувати" : "🔒 Заблокувати"}</button>
          <button type="button" class="pc-act" data-act="note">Нотатка</button>
          ${
            (warned || an) && hasPerm("sessions")
              ? `<button type="button" class="pc-act pc-act-ok" data-act="unblock">${an ? "✅ Розблокувати тест" : "✅ Зняти попередження"}</button>`
              : ""
          }
          ${
            s && hasPerm("sessions")
              ? `<button type="button" class="pc-act ${s.paused ? "pc-act-ok" : "pc-act-warn"}" data-act="pause">${s.paused ? "▶ Продовжити сесію" : "⏸ Призупинити сесію"}</button>`
              : ""
          }
          ${s ? '<button type="button" class="pc-act" data-act="finish">Завершити сесію</button>' : ""}
          <button type="button" class="pc-act" data-act="rename" title="Задати інший номер на цьому ПК">№ ➜</button>
          <button type="button" class="pc-act" data-act="reset" title="Попросити ПК ввести номер заново">Скинути №</button>
          <button type="button" class="pc-act pc-act-del" data-act="delete" title="Видалити комп’ютер" aria-label="Видалити">🗑</button>
        </div>
      </article>`;
    })
    .join("");
}

// --- реальний час: присутність (presence-pc) і події ---
const pcOnline = new Set(); // номери комп'ютерів, що зараз на зв'язку (за WebSocket)
let pcPresenceReady = false;
const pcOfflineTimers = new Map();
let pcRenderQueued = false;

function pcIsOnline(c) {
  return pcPresenceReady ? pcOnline.has(c.number) : !!c.online;
}

function queuePcRender() {
  if (pcRenderQueued) return;
  pcRenderQueued = true;
  requestAnimationFrame(() => {
    pcRenderQueued = false;
    renderComputers();
  });
}

function pcSortList() {
  pcList.sort((a, b) => String(a.number).localeCompare(String(b.number), "uk", { numeric: true, sensitivity: "base" }));
}

function upsertComputer(row) {
  if (!row || !row.number || String(row.number).toUpperCase() === "9019") return; // службовий ПК не показуємо
  // той самий ПК шукаємо за id (переіменування) або за попереднім номером, потім за номером
  let i = row.id ? pcList.findIndex((c) => c.id === row.id) : -1;
  if (i < 0 && row.previousNumber) i = pcList.findIndex((c) => c.number === row.previousNumber);
  if (i < 0) i = pcList.findIndex((c) => c.number === row.number);
  const prev = i >= 0 ? pcList[i].number : "";
  const { previousNumber, ...clean } = row;
  if (i >= 0) pcList[i] = { ...pcList[i], ...clean };
  else pcList.push(clean);
  // стан «на зв'язку» переходить на новий номер, поки ПК не перепідключився
  if (prev && prev !== row.number) {
    if (pcOnline.has(prev)) {
      pcOnline.delete(prev);
      pcOnline.add(row.number);
    }
    // прибрати можливий дублікат уже з новим номером (наприклад, створений присутністю)
    const dup = pcList.findIndex((c, idx) => idx !== i && c.number === row.number);
    if (dup >= 0) pcList.splice(dup, 1);
  }
  pcSortList();
  queuePcRender();
}

function pcCacheSave() {
  try {
    localStorage.setItem("nmt-pc-cache", JSON.stringify(pcList));
  } catch (_) {}
}

/** Список: спершу з локальної копії (миттєво), потім один швидкий запит. Далі все оновлюється через WebSocket. */
async function loadComputers() {
  if (pcLoading) return;
  pcLoading = true;
  if (!pcList.length) {
    try {
      const cached = JSON.parse(localStorage.getItem("nmt-pc-cache") || "null");
      if (Array.isArray(cached) && cached.length) {
        pcList = cached;
        renderComputers();
      }
    } catch (_) {}
  }
  try {
    const res = await fetch("/admin/computers");
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося отримати комп’ютери");
    pcList = data.computers || [];
    if (Array.isArray(data.groups)) pcGroups = data.groups;
    renderPcGroups();
    renderComputers();
    pcCacheSave();
  } catch (e) {
    console.error("Комп’ютери:", e);
    if (pcStatus && !pcList.length) pcStatus.textContent = "Помилка завантаження комп’ютерів.";
  } finally {
    pcLoading = false;
  }
}

/** Підписка на присутність і події (викликається з startRealtime, коли є WebSocket). */
function bindComputersRealtime(pusher, adminChannel) {
  const presence = pusher.subscribe("presence-pc");
  presence.bind("pusher:subscription_succeeded", (members) => {
    pcOnline.clear();
    members.each((m) => {
      if (m.info && m.info.t === "pc") pcOnline.add(String(m.info.n || m.id));
    });
    pcPresenceReady = true;
    queuePcRender();
  });
  presence.bind("pusher:member_added", (m) => {
    if (!(m.info && m.info.t === "pc")) return;
    const n = String(m.info.n || m.id);
    clearTimeout(pcOfflineTimers.get(n));
    pcOnline.add(n);
    if (!pcList.some((c) => c.number === n)) schedulePcRefresh(); // ще не знаємо цей ПК — підтягуємо
    queuePcRender();
  });
  presence.bind("pusher:member_removed", (m) => {
    if (!(m.info && m.info.t === "pc")) return;
    const n = String(m.info.n || m.id);
    // невелика затримка: при переході «вхід → тест» з'єднання коротко розривається
    clearTimeout(pcOfflineTimers.get(n));
    pcOfflineTimers.set(
      n,
      setTimeout(() => {
        pcOnline.delete(n);
        const c = pcList.find((x) => x.number === n);
        if (c) c.lastSeenAt = new Date().toISOString();
        queuePcRender();
      }, 4000)
    );
  });
  presence.bind("pusher:subscription_error", () => {
    pcPresenceReady = false; // без присутності користуємось запасним критерієм (ping/лог)
  });

  adminChannel.bind("computer", (row) => {
    upsertComputer(row);
    pcCacheSave();
  });
  adminChannel.bind("computer-removed", (e) => {
    pcList = pcList.filter((c) => c.number !== e.number);
    queuePcRender();
  });
}

/** Прогрес / завершення сесії → оновлюємо картку комп'ютера на місці. */
function pcOnProgress(p, finished) {
  const n = p && p.computerNumber;
  if (!n) return;
  const c = pcList.find((x) => x.number === n);
  if (!c) return;
  if (finished) {
    if (c.session && c.session.sessionId === p.sessionId) c.session = null;
  } else if (c.session && c.session.sessionId === p.sessionId) {
    c.session = {
      ...c.session,
      answeredCount: p.answeredCount,
      totalQuestions: p.totalQuestions || c.session.totalQuestions,
      progress: p.totalQuestions ? p.progress : c.session.progress,
      currentBlock: p.currentBlock,
      inBreak: p.inBreak,
    };
  } else {
    schedulePcRefresh(); // нова сесія на ПК — підтягнути ПІБ
    return;
  }
  queuePcRender();
}

async function pcApi(url, method, body) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
  return data;
}

pcGrid?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const card = btn.closest(".pc-card");
  const c = pcList.find((x) => x.id === card?.dataset.id);
  if (!c) return;
  try {
    const act = btn.dataset.act;
    if (act === "block") {
      if (!c.blocked && !window.confirm(`Заблокувати комп’ютер № ${c.number}? Вхід і тест з нього буде неможливий.`)) return;
      await pcApi(`/admin/computers/${encodeURIComponent(c.id)}`, "POST", { blocked: !c.blocked });
    } else if (act === "note") {
      const note = window.prompt(`Нотатка для комп’ютера № ${c.number}:`, c.note || "");
      if (note === null) return;
      await pcApi(`/admin/computers/${encodeURIComponent(c.id)}`, "POST", { note });
    } else if (act === "rename") {
      const number = window.prompt("Новий номер комп’ютера (у записі адмінки; на самому ПК номер у браузері не зміниться):", c.number);
      if (!number || number.trim() === c.number) return;
      await pcApi(`/admin/computers/${encodeURIComponent(c.id)}`, "POST", { number });
    } else if (act === "reset") {
      if (!window.confirm(`Попросити комп'ютер № ${c.number} ввести номер заново?`)) return;
      await pcApi(`/admin/computers/${encodeURIComponent(c.id)}/reset`, "POST", {});
    } else if (act === "unblock" && (c.session || c.annulled)) {
      const restoring = !c.session;
      const target = c.session || c.annulled;
      const name = target.fullName || target.login;
      const question = restoring
        ? `Розблокувати тест учня ${name} на ПК № ${c.number}?\n\n` +
          "• анулювання буде скасовано, учень продовжить з того самого місця;\n" +
          "• збережені відповіді лишаються, попередження обнуляються;\n" +
          "• час, що минув після анулювання, учневі повертається."
        : `Зняти попередження з учня ${name} на ПК № ${c.number}? Лічильник виходів з повноекранного режиму обнулиться.`;
      if (!window.confirm(question)) return;
      await pcApi(`/admin/active-sessions/${encodeURIComponent(target.sessionId)}/unblock`, "POST", {});
      showToast(restoring ? `Тест на ПК № ${c.number} розблоковано` : `Попередження на ПК № ${c.number} знято`, "success");
    } else if (act === "pause" && c.session) {
      const next = !c.session.paused;
      await pcApi(`/admin/active-sessions/${encodeURIComponent(c.session.sessionId)}/pause`, "POST", { paused: next });
      c.session = { ...c.session, paused: next };
      renderComputers();
      showToast(next ? `Сесію на ПК № ${c.number} призупинено` : `Сесію на ПК № ${c.number} продовжено`, "success");
    } else if (act === "finish" && c.session) {
      if (!window.confirm(`Достроково завершити сесію учня ${c.session.fullName || c.session.login}?`)) return;
      await pcApi(`/admin/active-sessions/${encodeURIComponent(c.session.sessionId)}/finish`, "POST", {});
    } else if (act === "delete") {
      if (!window.confirm(`Видалити комп’ютер № ${c.number} зі списку? Якщо за ним ще працюють, він з’явиться знову.`)) return;
      await pcApi(`/admin/computers/${encodeURIComponent(c.id)}`, "DELETE");
    }
    loadComputers();
  } catch (err) {
    window.alert(String(err.message || err));
  }
});

// група комп'ютера — випадаючий список просто на картці
pcGrid?.addEventListener("change", async (e) => {
  const sel = e.target.closest("[data-group-sel]");
  if (!sel) return;
  const c = pcList.find((x) => x.id === sel.closest(".pc-card")?.dataset.id);
  if (!c) return;
  try {
    await pcApi(`/admin/computers/${encodeURIComponent(c.id)}`, "POST", { groupId: sel.value });
    c.groupId = sel.value;
    renderPcGroups();
    renderComputers();
    pcCacheSave();
  } catch (err) {
    window.alert(String(err.message || err));
    renderComputers();
  }
});

document.getElementById("pcGroupFilter")?.addEventListener("change", renderComputers);

async function pcAddGroup() {
  const input = document.getElementById("pcNewGroup");
  const name = String(input?.value || "").trim();
  if (!name) return window.alert("Вкажіть назву групи.");
  try {
    await pcApi("/admin/computer-groups", "POST", { name });
    input.value = "";
    await loadPcGroups();
    renderComputers();
  } catch (err) {
    window.alert(String(err.message || err));
  }
}
document.getElementById("pcAddGroupBtn")?.addEventListener("click", pcAddGroup);
document.getElementById("pcNewGroup")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") pcAddGroup();
});

document.getElementById("pcGroupList")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-gact]");
  if (!btn) return;
  const g = pcGroups.find((x) => x.id === btn.closest("[data-gid]")?.dataset.gid);
  if (!g) return;
  try {
    if (btn.dataset.gact === "rename") {
      const name = window.prompt("Нова назва групи:", g.name);
      if (!name || name.trim() === g.name) return;
      await pcApi(`/admin/computer-groups/${encodeURIComponent(g.id)}`, "POST", { name });
    } else {
      if (!window.confirm(`Видалити групу «${g.name}»? Комп’ютери залишаться, але вже без групи.`)) return;
      await pcApi(`/admin/computer-groups/${encodeURIComponent(g.id)}`, "DELETE");
    }
    pcLoading = false;
    await loadComputers(); // оновлює і групи, і картки
  } catch (err) {
    window.alert(String(err.message || err));
  }
});

loadPcGroups(); // групи потрібні й у «Інструментах» (таймер), навіть якщо «Комп'ютери» не відкривали

document.getElementById("pcSearch")?.addEventListener("input", renderComputers);
document.getElementById("pcFilter")?.addEventListener("change", renderComputers);

document.getElementById("pcAddBtn")?.addEventListener("click", async () => {
  const number = document.getElementById("pcNewNumber").value.trim();
  const note = document.getElementById("pcNewNote").value.trim();
  if (!number) return window.alert("Вкажіть номер комп’ютера.");
  try {
    await pcApi("/admin/computers", "POST", { number, note });
    document.getElementById("pcNewNumber").value = "";
    document.getElementById("pcNewNote").value = "";
    loadComputers();
  } catch (err) {
    window.alert(String(err.message || err));
  }
});

/** Оновлення вкладки: коли вона відкрита (раз на 10 с) і за подією WebSocket. */
function schedulePcRefresh() {
  clearTimeout(pcRefreshTimer);
  pcRefreshTimer = setTimeout(loadComputers, 800);
}

function startComputersPolling() {
  if (pcTimer) return;
  pcTimer = setInterval(() => {
    const active = document.getElementById("section-computers")?.classList.contains("active");
    if (active && !document.hidden && !realtimeConnected) loadComputers(); // з WebSocket усе приходить подіями
  }, 10000);
}
startComputersPolling();

// ===== Прогрес у реальному часі (WebSocket через Pusher Channels, безкоштовний план) =====
let realtimeConnected = false;
let realtimeStarted = false;
let rtRefreshTimer = null;

function setRealtimeBadge(state, text) {
  const el = document.getElementById("realtimeBadge");
  if (!el) return;
  el.dataset.state = state; // on | off | connecting
  el.textContent = text;
  el.classList.remove("hidden");
}

/** Оновлює один рядок таблиці «Активні сесії» за подією з сервера (без перезавантаження). */
function applyProgressEvent(p, isNew) {
  if (!p || !p.sessionId) return;
  const row = activeSessionsBody && activeSessionsBody.querySelector(`tr[data-sid="${CSS.escape(p.sessionId)}"]`);
  if (!row) {
    // нова сесія або список ще не завантажено — підтягуємо актуальний список (не частіше раз на 1,5 с)
    scheduleActiveRefresh();
    return;
  }
  const pct = Number(p.progress) || 0;
  const cell = (sel) => row.querySelector(sel);
  const prog = cell(".c-progress");
  if (prog) {
    prog.innerHTML = `
      <div class="progress-bar"><div class="progress-fill" style="width:${pct}%">${pct > 10 ? pct + "%" : ""}</div></div>
      <span style="font-size:0.8rem;margin-left:6px;">${p.answeredCount}/${p.totalQuestions}</span>`;
  }
  const pc = cell(".c-pc");
  if (pc && p.computerNumber) pc.textContent = "№ " + p.computerNumber;
  const blk = cell(".c-block");
  if (blk) blk.textContent = String(p.currentBlock || 1);
  const q = cell(".c-question");
  if (q) {
    const t = p.currentQuestionText || "—";
    q.textContent = t.length > 50 ? t.slice(0, 50) + "..." : t;
    q.title = t;
  }
  const qs = cell(".c-qsubject");
  if (qs) qs.textContent = p.currentQuestionSubject || "—";
  const st = cell(".c-status");
  if (st) {
    st.innerHTML = p.inBreak
      ? `<span class="status-in-break">⏸ Перерва</span>`
      : `<span class="status-active">● Активна</span>`;
  }
  // підсвітка оновленого рядка
  row.classList.remove("row-flash");
  void row.offsetWidth; // перезапуск анімації
  row.classList.add("row-flash");
  // тримаємо локальні дані актуальними
  const item = activeSessions.find((s) => String(s.sessionId) === p.sessionId);
  if (item) Object.assign(item, p);
  queueActiveMarksRefresh(p.sessionId);
}

function removeActiveRow(sessionId) {
  const rows = activeRowsOf(sessionId);
  rows.forEach((row) => row.classList.add("row-leave"));
  if (rows.length) setTimeout(() => rows.forEach((row) => row.remove()), 350);
  activeSessions = activeSessions.filter((s) => String(s.sessionId) !== sessionId);
  if (activeSessionsStatus) {
    activeSessionsStatus.textContent = activeSessions.length
      ? `Активних сесій: ${activeSessions.length}`
      : "Активних сесій немає";
  }
}

function scheduleActiveRefresh() {
  clearTimeout(rtRefreshTimer);
  rtRefreshTimer = setTimeout(() => {
    activeSessionsInFlight = false;
    loadActiveSessions();
  }, 1500);
}

let rtResultsTimer = null;
function scheduleResultsRefresh() {
  clearTimeout(rtResultsTimer);
  rtResultsTimer = setTimeout(() => {
    loadOverviewStats();
    loadAdminResults();
    loadPeriods();
  }, 2500);
}

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    if (window.Pusher) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Не вдалося завантажити клієнт WebSocket"));
    document.head.appendChild(s);
  });
}

async function startRealtime() {
  if (realtimeStarted) return;
  realtimeStarted = true;
  try {
    const res = await fetch("/admin/realtime-config");
    const cfg = await res.json();
    if (!cfg || !cfg.enabled) {
      setRealtimeBadge("off", "Оновлення раз на 10 с");
      return;
    }
    setRealtimeBadge("connecting", "Підключення…");
    await loadScriptOnce("https://cdnjs.cloudflare.com/ajax/libs/pusher/8.4.0/pusher.min.js");
    const pusher = new window.Pusher(cfg.key, {
      cluster: cfg.cluster,
      forceTLS: true,
      authEndpoint: "/realtime/auth",
      auth: { params: { type: "admin" } },
    });
    pusher.connection.bind("connected", () => {
      realtimeConnected = true;
      setRealtimeBadge("on", "Наживо");
      scheduleActiveRefresh(); // синхронізація після (пере)підключення
    });
    pusher.connection.bind("state_change", (s) => {
      if (s.current === "connected") return;
      realtimeConnected = false;
      setRealtimeBadge(s.current === "connecting" ? "connecting" : "off", s.current === "connecting" ? "Підключення…" : "Без зв’язку — оновлення раз на 10 с");
    });
    const channel = pusher.subscribe(cfg.channel);
    channel.bind("progress", (p) => {
      applyProgressEvent(p);
      pcOnProgress(p, false);
    });
    bindComputersRealtime(pusher, channel);
    channel.bind("finished", (p) => {
      removeActiveRow(p.sessionId);
      pcOnProgress(p, true);
      scheduleResultsRefresh(); // з'явився новий результат / змінились лічильники
    });
  } catch (e) {
    console.error("Realtime:", e);
    setRealtimeBadge("off", "Оновлення раз на 10 с");
  }
}

// «Минуло часу» оновлюється локально — без запитів
setInterval(() => {
  if (!activeSessionsBody || document.hidden) return;
  activeSessionsBody.querySelectorAll(".c-elapsed[data-started]").forEach((td) => {
    const iso = td.dataset.started;
    if (iso) td.textContent = `${formatTimeAgo(iso)} тому`;
  });
}, 5000);

// ===== Навчальні роки / сесії =====
const PERIOD_STORAGE_KEY = "nmt-admin-period";
let periodsList = [];


let freshUntil = 0; // після кнопки «Оновити» ~30 с запити йдуть повз кеш
function withPeriod(url) {
  if (Date.now() < freshUntil) url += (url.includes("?") ? "&" : "?") + "fresh=1";
  if (!currentPeriodId) return url;
  return url + (url.includes("?") ? "&" : "?") + "period=" + encodeURIComponent(currentPeriodId);
}

function periodLabel(p) {
  return `${p.year} · ${p.name}${p.isCurrent ? " (поточний)" : ""}`;
}

function renderPeriodSwitch() {
  const sel = document.getElementById("periodSelect");
  if (!sel) return;
  sel.innerHTML =
    periodsList
      .map(
        (p) =>
          `<option value="${escapeCell(p.id)}">${escapeCell(periodLabel(p))} — учнів: ${p.students}, результатів: ${p.results}</option>`
      )
      .join("") + `<option value="all">Усі періоди</option>`;
  sel.value = currentPeriodId || "all";
  const sel0 = periodsList.find((p) => p.id === currentPeriodId);
  document.getElementById("periodCurrentBtn")?.classList.toggle("hidden", !sel0 || sel0.isCurrent);
  const hint = document.getElementById("importPeriodHint");
  if (hint) {
    hint.textContent = sel0
      ? `Нові облікові записи буде додано в період: ${sel0.year} · ${sel0.name}`
      : "Оберіть конкретний період — нові облікові записи буде додано в поточний.";
  }
}

async function loadPeriods() {
  try {
    const res = await fetch(Date.now() < freshUntil ? "/admin/periods?fresh=1" : "/admin/periods");
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося отримати періоди");
    periodsList = data.periods || [];
    let saved = "";
    try { saved = localStorage.getItem(PERIOD_STORAGE_KEY) || ""; } catch (_) {}
    const exists = (id) => periodsList.some((p) => p.id === id);
    if (saved === "all") currentPeriodId = "";
    else if (saved && exists(saved)) currentPeriodId = saved;
    else {
      const cur = periodsList.find((p) => p.isCurrent) || periodsList[0];
      currentPeriodId = cur ? cur.id : "";
    }
    renderPeriodSwitch();
  } catch (e) {
    console.error("Помилка завантаження періодів:", e);
  }
}

function resetDataForPeriod() {
  allResults = [];
  resultsAll = [];
  resultsView = [];
  resultsEtag = "";
  resultsTotal = 0;
  allStudents = [];
  studentsTotal = 0;
  activeSessions = [];
  activeSessionsShown = false;
  serverStats = null;
  statsLoaded.active = statsLoaded.results = statsLoaded.students = false;
  if (resultsBody) resultsBody.innerHTML = "";
  if (studentsBody) studentsBody.innerHTML = "";
  if (activeSessionsBody) activeSessionsBody.innerHTML = "";
  document.querySelectorAll("[data-stat]").forEach((el) => (el.textContent = "…"));
  selectedResults.clear();
  selectedStudents.clear();
  document.querySelectorAll(".row-check-all").forEach((c) => (c.checked = false));
  const sa = document.getElementById("studentsSelectAll");
  if (sa) sa.checked = false;
  if (typeof refreshBulkBar === "function") refreshBulkBar();
}

function reloadForPeriod() {
  resetDataForPeriod();
  loadOverviewStats();
  loadAdminResults({ local: true });
  loadAdminStudents();
  activeSessionsInFlight = false;
  loadActiveSessions();
}

document.getElementById("periodSelect")?.addEventListener("change", (e) => {
  const v = e.target.value;
  currentPeriodId = v === "all" ? "" : v;
  try { localStorage.setItem(PERIOD_STORAGE_KEY, v); } catch (_) {}
  renderPeriodSwitch();
  reloadForPeriod();
});

document.getElementById("periodAddBtn")?.addEventListener("click", async () => {
  const defYear = (() => {
    const d = new Date();
    const y = d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1;
    return `${y}/${y + 1}`;
  })();
  const year = window.prompt("Навчальний рік (наприклад, 2025/2026):", defYear);
  if (!year || !year.trim()) return;
  const name = window.prompt("Назва сесії (наприклад, Основна сесія, Додаткова сесія):", "Основна сесія");
  if (!name || !name.trim()) return;
  const makeCurrent = window.confirm("Зробити цей період поточним (для нових імпортів і нових сесій учнів)?");
  try {
    const res = await fetch("/admin/periods", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ year: year.trim(), name: name.trim(), makeCurrent }),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося створити період");
    await loadPeriods();
    currentPeriodId = data.period.id;
    try { localStorage.setItem(PERIOD_STORAGE_KEY, currentPeriodId); } catch (_) {}
    renderPeriodSwitch();
    reloadForPeriod();
  } catch (err) {
    window.alert(String(err.message || err));
  }
});

document.getElementById("periodCurrentBtn")?.addEventListener("click", async () => {
  if (!currentPeriodId) return;
  try {
    const res = await fetch(`/admin/periods/${encodeURIComponent(currentPeriodId)}/current`, { method: "POST" });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося змінити поточний період");
    await loadPeriods();
  } catch (err) {
    window.alert(String(err.message || err));
  }
});

// ===== Розподіл поточних записів за сесіями (разова операція) =====
async function runSplit(dryRun) {
  const status = document.getElementById("splitStatus");
  const val = (id) => String(document.getElementById(id)?.value || "").trim();
  const payload = {
    year: val("splitYear"),
    sessions: [
      { name: val("splitName1"), date: val("splitDate1") },
      { name: val("splitName2"), date: val("splitDate2") },
    ],
    noResultsUsersTo: Number(val("splitNoResults")) === 0 ? 0 : 1,
    dryRun,
  };
  if (!dryRun) {
    const ok = window.confirm(
      `Перенести ВСІ наявні записи у ${payload.year} і розкласти по сесіях за датою? Дію складно скасувати.`
    );
    if (!ok) return;
  }
  const btns = [document.getElementById("splitPreviewBtn"), document.getElementById("splitApplyBtn")];
  btns.forEach((b) => b && (b.disabled = true));
  if (status) status.textContent = dryRun ? "Рахуємо…" : "Переносимо…";
  try {
    const res = await fetch("/admin/periods/split-by-date", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
    const p = data.preview;
    const lines = p.sessions.map(
      (s) => `${p.year} · ${s.name}: результатів ${s.results} (у цей день: ${s.onTheDay}), учнів ${s.students}`
    );
    lines.push(`Результатів поза двома датами (віднесено до найближчої сесії): ${p.outsideDays}`);
    lines.push(`Учнів, що проходили в обох сесіях (залишено в останній): ${p.studentsInBoth}`);
    lines.push(`Учнів без результатів: ${p.studentsWithoutResults} → ${p.studentsWithoutResultsTo}`);
    if (data.dryRun) {
      status.textContent = "Попередній перегляд (нічого не змінено):\n" + lines.join("\n");
    } else {
      status.textContent = "Готово.\n" + lines.join("\n");
      await loadPeriods();
      reloadForPeriod();
    }
  } catch (err) {
    if (status) status.textContent = "Помилка: " + String(err.message || err);
  } finally {
    btns.forEach((b) => b && (b.disabled = false));
  }
}
document.getElementById("splitPreviewBtn")?.addEventListener("click", () => runSplit(true));
document.getElementById("splitApplyBtn")?.addEventListener("click", () => runSplit(false));

setLoaderProgress(12);

// Спочатку періоди (визначають, які дані показувати), потім усі дані паралельно.
loadPeriods().finally(() => {
  startRealtime();
  loadOverviewStats();
  const bootLoads = [loadExamGate(), loadAdminResults({ local: true }), loadActiveSessions()];
  bootLoads.forEach((p) => p.then(markLoaderStep, markLoaderStep));
  loadAdminStudents();
});

// Прелоадер: лише поки є що малювати — не довше ~250 мс
setTimeout(hidePreloader, 250);

// ===== Active Sessions Real-time Support =====

function formatTimeAgo(isoString) {
  if (!isoString) return "—";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "—";
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffSec = Math.floor((diffMs % 66000) / 1000);

  if (diffMin === 0) return `${diffSec}s`;
  if (diffMin < 60) return `${diffMin}m`;
  const diffHours = Math.floor(diffMin / 60);
  return `${diffHours}h`;
}

function formatSessionTime(seconds) {
  if (seconds <= 0) return "0 сек";
  if (seconds < 60) return `${seconds} сек`;
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (minutes < 60) return `${minutes}m ${secs}s`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}h ${mins}m`;
}

function renderActiveSessionsTable(sessions, append = false) {
  if (!activeSessionsBody) return;
  if (!activeViewOld) renderActiveJournalHead();
  if (!append) activeSessionsBody.innerHTML = "";
  if (append && (!Array.isArray(sessions) || sessions.length === 0)) return;

  if (!Array.isArray(sessions) || sessions.length === 0) {
    const tr = document.createElement("tr");
    // colspan має дорівнювати кількості колонок: у фіксованій розкладці зайві колонки стискають заголовки
    const cols = activeViewOld ? 12 : AJ_GROUPS.length + 1;
    tr.innerHTML = `<td colspan="${cols}" style="text-align: center; padding: 20px;">Активних сесій немає</td>`;
    activeSessionsBody.appendChild(tr);
    return;
  }

  sessions.forEach((session) => activeSessionsBody.appendChild(buildActiveRow(session)));
  updateCollapseAllBtn();
}

// ===== Вигляд таблиці активних сесій: новий (відповіді за предметами) / старий =====
const ACTIVE_VIEW_KEY = "nmt-admin-active-view";
let activeViewOld = false;
try { activeViewOld = localStorage.getItem(ACTIVE_VIEW_KEY) === "old"; } catch (_) {}

function applyActiveView() {
  document.getElementById("activeHeadNew")?.classList.toggle("hidden", activeViewOld);
  document.getElementById("activeHeadOld")?.classList.toggle("hidden", !activeViewOld);
  document.getElementById("activeMarksLegend")?.classList.toggle("hidden", activeViewOld);
  document.getElementById("activeSessionsTable")?.classList.toggle("aj", !activeViewOld);
  const btn = document.getElementById("activeViewToggle");
  if (btn) btn.textContent = activeViewOld ? "Новий вигляд" : "Старий вигляд";
}
applyActiveView();

document.getElementById("activeViewToggle")?.addEventListener("click", () => {
  activeViewOld = !activeViewOld;
  try { localStorage.setItem(ACTIVE_VIEW_KEY, activeViewOld ? "old" : "new"); } catch (_) {}
  applyActiveView();
  renderActiveSessionsTable(activeSessions);
});

const AM_MARKS = {
  1: ["ok", "✓", "правильно"],
  0: ["bad", "✕", "неправильно"],
  p: ["part", "±", "частково"],
  "-": ["none", "—", "без відповіді"],
};

// Журнал: одна спільна таблиця (№ + предмети); учні йдуть блоками, кожен зі своєю шапкою
const AJ_GROUPS = [
  ["ukr_language", "Українська мова"],
  ["math", "Математика"],
  ["history", "Історія України"],
  ["elective", "Предмет за вибором"],
];
function journalSubject(session, key) {
  const subjects = Array.isArray(session && session.subjects) ? session.subjects : [];
  return key === "elective" ? subjects.find((s) => !s.core) : subjects.find((s) => s.slug === key);
}

function renderActiveJournalHead() {
  const head = document.getElementById("activeHeadNew");
  if (!head || head.childElementCount) return;
  const subjects = AJ_GROUPS.map(([, name]) => `<th class="aj-subj-h">${name}</th>`).join("");
  head.innerHTML = `<tr><th class="aj-num-h">№</th>${subjects}</tr>`;
}

/** Рядки відповідей одного учня у спільній таблиці: бали за предметами + рядок на кожне питання. */
function journalAnswerRows(session) {
  const sid = escapeCell(String(session.sessionId || ""));
  const collapsed = activeCollapsed.has(String(session.sessionId || ""));
  const subjects = AJ_GROUPS.map(([key, title]) => {
    const subj = journalSubject(session, key);
    return {
      name: subj && subj.name ? subj.name : title,
      slug: subj && subj.slug ? subj.slug : key === "elective" ? "" : key,
      marks: String((subj && subj.marks) || "").split(""),
      numbers: subj && Array.isArray(subj.numbers) ? subj.numbers : [],
      correct: Number(subj && subj.correct) || 0,
      total: Number(subj && subj.total) || 0,
      score: Number(subj && subj.score) || 0,
      maxScore: Number(subj && subj.maxScore) || 0,
      has: !!subj,
    };
  });
  const scores = subjects
    .map((s) => {
      if (!s.has) return `<td class="aj-score">—</td>`;
      const ratio = s.maxScore ? s.score / s.maxScore : s.total ? s.correct / s.total : 0;
      const scaleHtml = adminScaleInline(s.slug, s.score, false, "aj-scale");
      return `<td class="aj-score">
        <div class="aj-score-top"><span class="aj-score-name">${escapeCell(s.name)}</span><span class="aj-points" title="Бали за предмет"><b>${s.score}</b> / ${s.maxScore} б.${scaleHtml}</span></div>
        <div class="bar"><span class="bar-${barTier(ratio)}" style="width:${Math.round(ratio * 100)}%"></span></div>
        <div class="aj-score-sub">правильних відповідей: ${s.correct} з ${s.total}</div>
      </td>`;
    })
    .join("");
  let html = `<tr class="aj-scores" data-sid="${sid}"><td class="aj-num"></td>${scores}</tr>`;
  const maxRows = Math.max(0, ...subjects.map((s) => s.marks.length));
  for (let i = 0; i < maxRows; i += 1) {
    html += `<tr class="aj-q${collapsed ? " hidden" : ""}" data-sid="${sid}"><td class="aj-num">${i + 1}</td>`;
    subjects.forEach((s) => {
      const ch = s.marks[i];
      if (ch === undefined) {
        html += `<td class="aj-empty"></td>`;
        return;
      }
      const [cls, sym, text] = AM_MARKS[ch] || AM_MARKS["-"];
      html += `<td class="aj-res aj-${cls}" title="${escapeCell(s.name)} № ${s.numbers[i] || i + 1} — ${text}">${sym}</td>`;
    });
    html += "</tr>";
  }
  return html;
}

// Згорнуті учні: рядки з відповідями приховано, шапка й бали за предметами лишаються
const ACTIVE_COLLAPSED_KEY = "nmt-admin-active-collapsed";
const activeCollapsed = new Set();
try {
  (JSON.parse(localStorage.getItem(ACTIVE_COLLAPSED_KEY) || "[]") || []).forEach((id) => activeCollapsed.add(String(id)));
} catch (_) {}

function saveActiveCollapsed() {
  try { localStorage.setItem(ACTIVE_COLLAPSED_KEY, JSON.stringify([...activeCollapsed].slice(-500))); } catch (_) {}
}

function journalCollapseBtn(sessionId) {
  const collapsed = activeCollapsed.has(String(sessionId || ""));
  return `<button type="button" class="aj-toggle" data-aj-toggle="${escapeCell(String(sessionId || ""))}" aria-expanded="${!collapsed}">${
    collapsed ? "▸ Розгорнути" : "▾ Згорнути"
  }</button>`;
}

function setActiveCollapsed(sessionId, collapsed) {
  const sid = String(sessionId || "");
  if (!sid) return;
  if (collapsed) activeCollapsed.add(sid);
  else activeCollapsed.delete(sid);
  activeRowsOf(sid).forEach((row) => {
    if (row.classList.contains("aj-q")) row.classList.toggle("hidden", collapsed);
    const btn = row.querySelector("[data-aj-toggle]");
    if (btn) {
      btn.textContent = collapsed ? "▸ Розгорнути" : "▾ Згорнути";
      btn.setAttribute("aria-expanded", String(!collapsed));
    }
  });
}

function updateCollapseAllBtn() {
  const btn = document.getElementById("activeCollapseAll");
  if (!btn) return;
  btn.classList.toggle("hidden", activeViewOld);
  const all = activeSessions.length > 0 && activeSessions.every((x) => activeCollapsed.has(String(x.sessionId)));
  btn.textContent = all ? "Розгорнути всіх" : "Згорнути всіх";
  btn.dataset.mode = all ? "expand" : "collapse";
}

activeSessionsBody?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-aj-toggle]");
  if (!btn) return;
  const sid = btn.dataset.ajToggle;
  setActiveCollapsed(sid, !activeCollapsed.has(sid));
  saveActiveCollapsed();
  updateCollapseAllBtn();
});

document.getElementById("activeCollapseAll")?.addEventListener("click", (e) => {
  const collapse = e.currentTarget.dataset.mode !== "expand";
  activeSessions.forEach((x) => setActiveCollapsed(x.sessionId, collapse));
  saveActiveCollapsed();
  updateCollapseAllBtn();
});

/** Бали учня за частинами тесту (блок 1, блок 2) і разом — у шапці учня. */
function journalScoreChips(sc) {
  if (!sc) return "";
  const chip = (label, v, max, cls) =>
    `<span class="aj-chip aj-pts ${cls || ""}">${label} <b>${Number(v) || 0}</b> / ${Number(max) || 0}</span>`;
  return (
    chip("Блок 1:", sc.block1, sc.block1Max) +
    chip("Блок 2:", sc.block2, sc.block2Max) +
    chip("Разом:", sc.total, sc.totalMax, "aj-pts-total")
  );
}

/** Усі рядки учня в таблиці (у новому вигляді їх багато: шапка, бали, питання). */
function activeRowsOf(sessionId) {
  if (!activeSessionsBody) return [];
  return [...activeSessionsBody.querySelectorAll(`tr[data-sid="${CSS.escape(String(sessionId))}"]`)];
}

function buildActiveRow(session) {
  {
    const tr = document.createElement("tr");
    tr.dataset.sid = String(session.sessionId || "");

    // Визначити статус
    let statusBadge = session.inBreak
      ? `<span class="status-in-break">⏸ Перерва</span>`
      : `<span class="status-active">● Активна</span>`;

    const progressPercent = session.progress || 0;
    const progressBar = `
      <div class="progress-bar">
        <div class="progress-fill" style="width: ${progressPercent}%">
          ${progressPercent > 10 ? progressPercent + "%" : ""}
        </div>
      </div>
      <span style="font-size: 0.8rem; margin-left: 6px;">${session.answeredCount}/${session.totalQuestions}</span>
    `;

    const questionText = session.currentQuestionText || "—";
    const questionDisplay = questionText.length > 50 ? questionText.substring(0, 50) + "..." : questionText;

    const subjectDisplay = session.currentQuestionSubject || "—";

    const timeAgo = formatTimeAgo(session.startedAt);
    // достроково завершувати сесію може лише роль із правом керування сесіями
    const endBtn = hasPerm("sessions")
      ? `<button type="button" class="end-session-btn" data-end-session-id="${escapeCell(
          String(session.sessionId || "")
        )}" title="Достроково завершити сесію" aria-label="Достроково завершити сесію">✕</button>`
      : "";

    if (!activeViewOld) {
      // шапка учня: ПІБ та основні дані одним рядком на всю ширину таблиці
      tr.className = "aj-student";
      tr.innerHTML = `
        <td colspan="${AJ_GROUPS.length + 1}">
          <div class="aj-bar">
            <span class="avatar" style="--h:${avatarHue(session.fullName)}">${escapeCell(initials(session.fullName))}</span>
            <div class="aj-who">
              <div class="aj-fio">${escapeCell(session.fullName)}</div>
              <div class="aj-login">${escapeCell(session.login)} · ${escapeCell(session.className)} клас</div>
            </div>
            <span class="aj-chip">ПК <b class="c-pc">${session.computerNumber ? "№ " + escapeCell(session.computerNumber) : "—"}</b></span>
            <span class="aj-chip">Блок <b class="c-block">${session.currentBlock}</b></span>
            <span class="aj-chip">⏱ <span class="c-elapsed" data-started="${escapeCell(String(session.startedAt || ""))}">${escapeCell(timeAgo)} тому</span></span>
            <span class="c-status">${statusBadge}</span>
            ${journalScoreChips(session.scores)}
            <span class="aj-progress c-progress">${progressBar}</span>
            ${journalCollapseBtn(session.sessionId)}
            ${endBtn}
          </div>
        </td>
      `;
      const frag = document.createDocumentFragment();
      frag.appendChild(tr);
      const tmp = document.createElement("tbody");
      tmp.innerHTML = journalAnswerRows(session);
      frag.append(...tmp.children);
      return frag;
    }

    tr.innerHTML = `
      <td data-label="Логін">${escapeCell(session.login)}</td>
      <td data-label="ПІБ">${escapeCell(session.fullName)}</td>
      <td data-label="Клас">${escapeCell(session.className)}</td>
      <td data-label="ПК" class="c-pc">${session.computerNumber ? "№ " + escapeCell(session.computerNumber) : "—"}</td>
      <td data-label="Предмет">${escapeCell(session.electiveSubject)}</td>
      <td data-label="Блок" class="c-block" style="text-align: center; font-weight: 700;">${session.currentBlock}</td>
      <td data-label="Прогрес" class="c-progress">${progressBar}</td>
      <td data-label="Поточне питання" class="question-text-cell c-question" title="${escapeCell(questionText)}">${escapeCell(questionDisplay)}</td>
      <td data-label="Предмет питання" class="c-qsubject">${escapeCell(subjectDisplay)}</td>
      <td data-label="Прошло часу" class="c-elapsed" data-started="${escapeCell(String(session.startedAt || ""))}" style="font-size: 0.85rem;">${escapeCell(timeAgo)} тому</td>
      <td data-label="Статус" class="c-status">${statusBadge}</td>
      <td data-label="Дія" style="text-align:center;">${endBtn || "—"}</td>
    `;

    return tr;
  }
}

// Після події прогресу позначки відповідей дотягуються точково (у самій події їх немає — канал публічний)
const activeMarksQueue = new Set();
let activeMarksTimer = null;
function queueActiveMarksRefresh(sessionId) {
  if (activeViewOld || !sessionId) return;
  activeMarksQueue.add(String(sessionId));
  if (activeMarksTimer) return;
  activeMarksTimer = setTimeout(async () => {
    activeMarksTimer = null;
    const ids = [...activeMarksQueue].slice(0, 100);
    ids.forEach((id) => activeMarksQueue.delete(id));
    try {
      const res = await fetch(`/admin/active-sessions?ids=${encodeURIComponent(ids.join(","))}`);
      const data = await res.json();
      if (!res.ok || data.success === false) return;
      const fetched = data.sessions || [];
      fetched.forEach((s) => {
        const idx = activeSessions.findIndex((x) => String(x.sessionId) === String(s.sessionId));
        if (idx >= 0) activeSessions[idx] = s;
      });
      if (activeViewOld) return;
      fetched.forEach((s) => {
        const old = activeRowsOf(s.sessionId);
        if (!old.length || activeViewOld) return;
        const fresh = buildActiveRow(s);
        (fresh.firstElementChild || fresh).classList.add("row-flash");
        old[0].before(fresh);
        old.forEach((row) => row.remove());
      });
    } catch (e) {
      console.error("Помилка оновлення відповідей:", e);
    }
    if (activeMarksQueue.size) queueActiveMarksRefresh([...activeMarksQueue][0]);
  }, 1000);
}

async function finishActiveSession(sessionId) {
  const sid = String(sessionId || "").trim();
  if (!sid) return;
  const ok = window.confirm("Достроково завершити цю сесію?");
  if (!ok) return;
  try {
    const response = await fetch(`/admin/active-sessions/${encodeURIComponent(sid)}/finish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const data = await response.json();
    if (!response.ok || data.success === false) {
      throw new Error(data.message || "Не вдалося завершити сесію");
    }
    loadActiveSessions();
  } catch (err) {
    window.alert(String(err.message || err));
  }
}

let activeSessionsInFlight = false;
let activeSessionsShown = false; // чи вже малювали таблицю (далі оновлюємо без миготіння)
const ACTIVE_FIRST = 10;
const ACTIVE_CHUNK = 25;

async function fetchActivePage(skip, limit) {
  const response = await fetch(`/admin/active-sessions?limit=${limit}&skip=${skip}`);
  const data = await response.json();
  if (!response.ok || data.success === false) {
    throw new Error(data.message || "Не вдалося отримати активні сесії");
  }
  return data;
}

/**
 * Активні сесії: перші 10 показуються одразу, решта дотягується порціями по 25 у фоні.
 * Нове опитування (раз на 10 с) не стартує, поки попереднє не завершилось.
 */
async function loadActiveSessions() {
  if (!activeSessionsStatus) return;
  if (activeSessionsInFlight || document.hidden) return;
  activeSessionsInFlight = true;
  const periodAtStart = currentPeriodId;

  try {
    const first = await fetchActivePage(0, ACTIVE_FIRST);
    if (periodAtStart !== currentPeriodId) return; // період змінили під час завантаження
    let loaded = Array.isArray(first.sessions) ? first.sessions : [];
    const total = Number(first.count) || loaded.length;
    const setStatus = () => {
      activeSessionsStatus.textContent =
        total === 0
          ? "Активних сесій немає"
          : loaded.length < total
          ? `Активних сесій: ${total}. Завантажено: ${loaded.length}…`
          : `Активних сесій: ${total}`;
    };
    activeSessions = loaded;
    setStatus();
    if (!activeSessionsShown) renderActiveSessionsTable(loaded);

    let skip = ACTIVE_FIRST;
    while (loaded.length < total) {
      const page = await fetchActivePage(skip, ACTIVE_CHUNK);
      if (periodAtStart !== currentPeriodId) return;
      const rows = Array.isArray(page.sessions) ? page.sessions : [];
      if (!rows.length) break;
      loaded = loaded.concat(rows);
      skip += ACTIVE_CHUNK;
      activeSessions = loaded;
      setStatus();
      if (!activeSessionsShown) renderActiveSessionsTable(rows, true);
    }
    statsLoaded.active = true;
    activeSessions = loaded;
    if (activeSessionsShown) renderActiveSessionsTable(loaded); // повторне оновлення — одним махом
    activeSessionsShown = true;
    activeSessionsStatus.textContent =
      loaded.length === 0 ? "Активних сесій немає" : `Активних сесій: ${loaded.length}`;
    updateOverviewStats();
  } catch (error) {
    console.error("Помилка завантаження активних сесій:", error);
    activeSessionsStatus.textContent = "Помилка завантаження активних сесій.";
  } finally {
    activeSessionsInFlight = false;
  }
}

function startAutoRefresh() {
  // Clear existing interval if any
  if (activeSessionsRefreshInterval) {
    clearInterval(activeSessionsRefreshInterval);
    activeSessionsRefreshInterval = null;
  }

  // Інтервал 10 с (раніше 3 с перевантажував БД)
  let autoTick = 0;
  activeSessionsRefreshInterval = setInterval(() => {
    if (realtimeConnected && ++autoTick % 6 !== 0) return; // з WebSocket достатньо звіряти раз на хвилину
    loadActiveSessions();
  }, 10000);

  // Load immediately
  loadActiveSessions();
}

function stopAutoRefresh() {
  if (activeSessionsRefreshInterval) {
    clearInterval(activeSessionsRefreshInterval);
    activeSessionsRefreshInterval = null;
  }
}

if (autoRefreshCheckbox) {
  autoRefreshCheckbox.addEventListener("change", (e) => {
    if (e.target.checked) {
      startAutoRefresh();
    } else {
      stopAutoRefresh();
    }
  });
}

if (refreshActiveSessionsBtn) {
  refreshActiveSessionsBtn.addEventListener("click", () => {
    loadActiveSessions();
  });
}

if (activeSessionsBody) {
  activeSessionsBody.addEventListener("click", (event) => {
    const btn = event.target && event.target.closest ? event.target.closest("[data-end-session-id]") : null;
    if (!btn) return;
    const sid = String(btn.dataset.endSessionId || "").trim();
    if (!sid) return;
    finishActiveSession(sid);
  });
}

// Start auto-refresh by default
startAutoRefresh();

// ===== Вкладка «Таймер»: додати / забрати / встановити час усім, групі або вибраним учням =====
const tmBody = document.getElementById("tmBody");
const tmSelected = new Set();
let tmMode = "add"; // add | sub | set
let tmRowsKey = "";
let tmSeenServerNow = 0;
let tmClockSkewMs = 0; // годинник сервера мінус годинник цього комп'ютера

function tmFormat(totalSeconds) {
  const t = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function tmDurationText(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return [m ? `${m} хв` : "", s || !m ? `${s} с` : ""].filter(Boolean).join(" ");
}

/** Залишок часу етапу в секундах; null — відлік зараз не йде (перерва або етап не розпочато). */
function tmLeft(session) {
  if (session && session.paused) return session.pausedLeftSeconds == null ? null : Number(session.pausedLeftSeconds);
  if (!session || session.inBreak || !session.blockEndsAt) return null;
  const end = new Date(session.blockEndsAt).getTime();
  if (Number.isNaN(end)) return null;
  return Math.max(0, Math.floor((end - (Date.now() + tmClockSkewMs)) / 1000));
}

function tmInputSeconds() {
  const m = Math.max(0, Math.floor(Number(document.getElementById("tmMinutes")?.value) || 0));
  const s = Math.max(0, Math.floor(Number(document.getElementById("tmSeconds")?.value) || 0));
  return m * 60 + s;
}

/** Залишок після застосування дії (для попереднього перегляду). */
function tmAfter(session) {
  const value = tmInputSeconds();
  if (tmMode === "set") return value;
  const left = tmLeft(session);
  if (left == null) return null;
  return tmMode === "add" ? left + value : Math.max(0, left - value);
}

function tmFilters() {
  return {
    groupId: String(document.getElementById("setTimerGroup")?.value || ""),
    q: String(document.getElementById("tmSearch")?.value || "").trim().toLowerCase(),
  };
}

function tmShownSessions() {
  const f = tmFilters();
  let numbers = null;
  if (f.groupId && typeof pcList !== "undefined" && Array.isArray(pcList)) {
    numbers = new Set(pcList.filter((c) => c.groupId === f.groupId).map((c) => String(c.number)));
  }
  return (Array.isArray(activeSessions) ? activeSessions : []).filter((s) => {
    if (numbers && !numbers.has(String(s.computerNumber || ""))) return false;
    if (f.q) {
      const hay = `${s.fullName || ""} ${s.login || ""} ${s.className || ""} ${s.computerNumber || ""}`.toLowerCase();
      if (!hay.includes(f.q)) return false;
    }
    return true;
  });
}

/** Кого зачепить дія: позначені серед показаних, а якщо нічого не позначено — усі показані. */
function tmTargets() {
  const shown = tmShownSessions();
  const picked = shown.filter((s) => tmSelected.has(String(s.sessionId)));
  return { shown, picked, list: picked.length ? picked : shown };
}

function tmSyncClock() {
  let newest = 0;
  (Array.isArray(activeSessions) ? activeSessions : []).forEach((s) => {
    if (Number(s.serverNow) > newest) newest = Number(s.serverNow);
  });
  if (newest > tmSeenServerNow) {
    tmSeenServerNow = newest;
    tmClockSkewMs = newest - Date.now();
  }
}

function tmLeftCell(session) {
  if (session.inBreak) return `<span class="tm-muted">перерва</span>`;
  const left = tmLeft(session);
  if (left == null) return `<span class="tm-muted">—</span>`;
  return `<span class="tm-time-val${left <= 300 ? " low" : ""}">${tmFormat(left)}</span>${session.paused ? ' <span class="tm-muted">⏸ пауза</span>' : ""}`;
}

function tmAfterCell(session) {
  const after = tmAfter(session);
  if (after == null) return `<span class="tm-muted">без змін</span>`;
  return `<span class="tm-time-val">${tmFormat(after)}</span>`;
}

function renderTimerTab() {
  if (!tmBody) return;
  if (!document.getElementById("section-timer")?.classList.contains("active")) return;
  tmSyncClock();
  const { shown, picked, list } = tmTargets();
  const alive = new Set((Array.isArray(activeSessions) ? activeSessions : []).map((s) => String(s.sessionId)));
  [...tmSelected].forEach((id) => {
    if (!alive.has(id)) tmSelected.delete(id);
  });

  const key = shown.map((s) => `${s.sessionId}:${tmSelected.has(String(s.sessionId)) ? 1 : 0}:${s.currentBlock}:${s.computerNumber || ""}`).join("|");
  if (key !== tmRowsKey || !tmBody.childElementCount) {
    tmRowsKey = key;
    tmBody.innerHTML = shown.length
      ? shown
          .map((s) => {
            const sid = escapeCell(String(s.sessionId));
            const on = tmSelected.has(String(s.sessionId));
            return `<tr data-tm-sid="${sid}" class="${on ? "tm-picked" : ""}">
              <td class="tm-check" data-label=""><input type="checkbox" ${on ? "checked" : ""} aria-label="Вибрати ${escapeCell(s.fullName || "")}" /></td>
              <td data-label="Учень"><strong>${escapeCell(s.fullName || "—")}</strong><div class="tm-sub">${escapeCell(s.login || "")}</div></td>
              <td data-label="Клас">${escapeCell(s.className || "—")}</td>
              <td data-label="ПК">${s.computerNumber ? "№ " + escapeCell(s.computerNumber) : "—"}</td>
              <td data-label="Етап">${Number(s.currentBlock) || 1}</td>
              <td class="tm-left" data-label="Залишилось"></td>
              <td class="tm-after" data-label="Після зміни"></td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="7" style="text-align:center; padding: 20px;">${
          alive.size ? "За цими умовами сесій не знайдено" : "Активних сесій немає"
        }</td></tr>`;
  }
  // час оновлюємо в наявних рядках — позначки й прокрутка не збиваються
  const byId = new Map(shown.map((s) => [String(s.sessionId), s]));
  const affected = new Set(list.map((s) => String(s.sessionId)));
  tmBody.querySelectorAll("tr[data-tm-sid]").forEach((tr) => {
    const s = byId.get(tr.dataset.tmSid);
    if (!s) return;
    tr.querySelector(".tm-left").innerHTML = tmLeftCell(s);
    tr.querySelector(".tm-after").innerHTML = affected.has(tr.dataset.tmSid) ? tmAfterCell(s) : `<span class="tm-muted">—</span>`;
  });

  const all = document.getElementById("tmCheckAll");
  if (all) {
    all.checked = shown.length > 0 && picked.length === shown.length;
    all.indeterminate = picked.length > 0 && picked.length < shown.length;
  }
  const summary = document.getElementById("tmSummary");
  if (summary) {
    const f = tmFilters();
    const scope = picked.length
      ? `позначені учні: ${picked.length}`
      : f.groupId || f.q
      ? `усі показані в таблиці: ${shown.length}`
      : `усі активні сесії: ${shown.length}`;
    summary.textContent = `Зміна торкнеться — ${scope}`;
  }
  const clear = document.getElementById("tmClearBtn");
  if (clear) clear.classList.toggle("hidden", !tmSelected.size);
  const value = tmInputSeconds();
  const btn = document.getElementById("tmApplyBtn");
  if (btn) {
    btn.textContent =
      tmMode === "add" ? `Додати ${tmDurationText(value)}` : tmMode === "sub" ? `Забрати ${tmDurationText(value)}` : `Встановити ${tmDurationText(value)}`;
  }
}

function tmSetMode(mode) {
  tmMode = mode;
  document.querySelectorAll("#tmMode button").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  renderTimerTab();
}

document.getElementById("tmMode")?.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]");
  if (b) tmSetMode(b.dataset.mode);
});

document.getElementById("tmPresets")?.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-min]");
  if (!b) return;
  document.getElementById("tmMinutes").value = b.dataset.min;
  document.getElementById("tmSeconds").value = "0";
  renderTimerTab();
});

["tmMinutes", "tmSeconds", "tmSearch"].forEach((id) => document.getElementById(id)?.addEventListener("input", renderTimerTab));
document.getElementById("setTimerGroup")?.addEventListener("change", renderTimerTab);

tmBody?.addEventListener("click", (e) => {
  const tr = e.target.closest("tr[data-tm-sid]");
  if (!tr) return;
  const sid = tr.dataset.tmSid;
  if (tmSelected.has(sid)) tmSelected.delete(sid);
  else tmSelected.add(sid);
  renderTimerTab();
});

document.getElementById("tmCheckAll")?.addEventListener("change", (e) => {
  tmShownSessions().forEach((s) => {
    if (e.target.checked) tmSelected.add(String(s.sessionId));
    else tmSelected.delete(String(s.sessionId));
  });
  renderTimerTab();
});

document.getElementById("tmClearBtn")?.addEventListener("click", () => {
  tmSelected.clear();
  renderTimerTab();
});

document.getElementById("tmApplyBtn")?.addEventListener("click", async () => {
  const status = document.getElementById("tmStatus");
  const btn = document.getElementById("tmApplyBtn");
  const value = tmInputSeconds();
  if (tmMode !== "set" && value <= 0) {
    status.textContent = "Вкажіть час, більший за нуль.";
    return;
  }
  const { picked, list } = tmTargets();
  if (!list.length) {
    status.textContent = "Немає сесій, для яких можна змінити час.";
    return;
  }
  const f = tmFilters();
  const payload = { mode: tmMode === "set" ? "set" : "add", seconds: tmMode === "sub" ? -value : value };
  let whom;
  if (picked.length || f.q) {
    // позначені учні або результат пошуку — точний перелік сесій
    payload.sessionIds = list.map((s) => String(s.sessionId));
    whom = picked.length ? `позначених учнів (${list.length})` : `знайдених учнів (${list.length})`;
  } else {
    if (f.groupId) payload.groupId = f.groupId;
    const groupSel = document.getElementById("setTimerGroup");
    whom = f.groupId
      ? `сесій групи «${groupSel.options[groupSel.selectedIndex].text}» (${list.length})`
      : `УСІХ активних сесій (${list.length})`;
  }
  const what =
    tmMode === "add"
      ? `Додати ${tmDurationText(value)}`
      : tmMode === "sub"
      ? `Забрати ${tmDurationText(value)}`
      : `Встановити залишок ${tmDurationText(value)}`;
  if (!window.confirm(`${what} для ${whom}?`)) return;
  status.textContent = "Виконується...";
  btn.disabled = true;
  try {
    const resp = await fetch("/admin/set-timer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await resp.json();
    if (resp.ok && data.success) {
      const skipped = Number(data.skipped) || 0;
      status.textContent =
        `Час змінено для сесій: ${data.updated}` + (skipped ? `. Пропущено (перерва або етап не розпочато): ${skipped}` : "");
      showToast("Час змінено", "success");
      tmSelected.clear();
      activeSessionsInFlight = false;
      await loadActiveSessions();
      renderTimerTab();
    } else {
      status.textContent = data.message || "Помилка";
    }
  } catch (err) {
    status.textContent = "Помилка з'єднання";
  }
  btn.disabled = false;
});

setInterval(() => {
  if (!document.hidden) renderTimerTab();
}, 1000);

// ===== Огляд (дашборд) =====
function updateOverviewStats() {
  const results = Array.isArray(allResults) ? allResults : [];
  const annulled = results.filter((r) => isAnnulledStatus(r.status)).length;
  const finished = results.length - annulled;
  // Значення зі списків мають пріоритет, поки вони не завантажились — беремо швидкі серверні лічильники
  const s = serverStats || {};
  const map = {
    students: statsLoaded.students ? allStudents.length : s.students,
    active: statsLoaded.active ? activeSessions.length : s.active,
    results: statsLoaded.results ? results.length : s.results,
    finished: statsLoaded.results ? finished : s.finished,
    annulled: statsLoaded.results ? annulled : s.annulled,
  };
  Object.keys(map).forEach((key) => {
    if (map[key] == null) return;
    document.querySelectorAll(`[data-stat="${key}"]`).forEach((el) => {
      el.textContent = String(map[key]);
    });
  });
  renderOverviewWidgets();
}

// ----- Блоки головної сторінки: живі сесії, останні результати, середні бали -----
const OV_LIMIT = 6;

function renderOverviewLive() {
  const box = document.getElementById("ovLive");
  if (!box) return;
  const list = Array.isArray(activeSessions) ? activeSessions : [];
  if (!list.length) {
    box.innerHTML = `<div class="hint">${statsLoaded.active ? "Зараз ніхто не проходить тест." : "Завантаження..."}</div>`;
    return;
  }
  const rows = list.slice(0, OV_LIMIT).map((x) => {
    const pct = Number(x.progress) || 0;
    const sc = x.scores;
    return `<div class="ov-row">
      <span class="avatar" style="--h:${avatarHue(x.fullName)}">${escapeCell(initials(x.fullName))}</span>
      <div class="ov-who">
        <div class="ov-name">${escapeCell(x.fullName || "—")}</div>
        <div class="ov-sub">${escapeCell(x.className || "—")} клас${x.computerNumber ? " · ПК № " + escapeCell(x.computerNumber) : ""} · блок ${Number(x.currentBlock) || 1}${x.inBreak ? " · перерва" : ""}</div>
      </div>
      <div class="ov-side">
        ${sc ? `<span class="pill pill-none" title="Бали зараз">${Number(sc.total) || 0} / ${Number(sc.totalMax) || 0}</span>` : ""}
        <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
        <span>${Number(x.answeredCount) || 0}/${Number(x.totalQuestions) || 0}</span>
      </div>
    </div>`;
  });
  const more = list.length > OV_LIMIT ? `<div class="hint">і ще ${list.length - OV_LIMIT}…</div>` : "";
  box.innerHTML = rows.join("") + more;
}

function overviewFinishedResults() {
  return (Array.isArray(resultsAll) ? resultsAll : []).filter((r) => !isAnnulledStatus(r.status));
}

function renderOverviewRecent() {
  const box = document.getElementById("ovRecent");
  if (!box) return;
  const list = (Array.isArray(resultsAll) ? resultsAll : [])
    .slice()
    .sort((a, b) => new Date(b.finishedAt || 0) - new Date(a.finishedAt || 0))
    .slice(0, OV_LIMIT);
  if (!list.length) {
    box.innerHTML = `<div class="hint">${statsLoaded.results ? "У цьому періоді ще немає результатів." : "Завантаження..."}</div>`;
    return;
  }
  box.innerHTML = list
    .map((r) => {
      const d = normalizeReportForPopup(r);
      const annulled = isAnnulledStatus(r.status);
      return `<button type="button" class="ov-row" data-ov-result="${escapeCell(String(r.sessionId || ""))}" title="Відкрити деталі">
        <span class="avatar" style="--h:${avatarHue(d.fullName)}">${escapeCell(initials(d.fullName))}</span>
        <div class="ov-who">
          <div class="ov-name">${escapeCell(d.fullName)}</div>
          <div class="ov-sub">${escapeCell(r.className || "—")} клас · ${escapeCell(formatDate(r.finishedAt))}</div>
        </div>
        <div class="ov-side">${annulled ? `<span class="pill pill-low">анульовано</span>` : scorePill(d.total, d.totalMax, true)}</div>
      </button>`;
    })
    .join("");
}

function renderOverviewAverages() {
  const box = document.getElementById("ovAverages");
  const note = document.getElementById("ovAvgNote");
  if (!box) return;
  const list = overviewFinishedResults().map(normalizeReportForPopup);
  if (!list.length) {
    box.innerHTML = `<div class="hint">${statsLoaded.results ? "Середні бали з'являться після перших завершених тестів." : "Завантаження..."}</div>`;
    if (note) note.textContent = "";
    return;
  }
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const fmt = (v) => (Math.round(v * 10) / 10).toLocaleString("uk-UA");
  const names = ["Українська мова", "Математика", "Історія України", "Предмет за вибором"];
  const items = names.map((name, i) => {
    const rows = list.map((d) => d.subjects[i]).filter((x) => x && x.max > 0);
    return { name, score: avg(rows.map((x) => x.score)), max: avg(rows.map((x) => x.max)), n: rows.length };
  });
  const withTotal = list.filter((d) => d.totalMax > 0);
  const total = { score: avg(withTotal.map((d) => d.total)), max: avg(withTotal.map((d) => d.totalMax)) };
  const best = list.reduce((m, d) => (d.total > m.total ? d : m), list[0]);
  const card = (label, it, cls, extra) => {
    const ratio = it.max > 0 ? it.score / it.max : 0;
    return `<div class="ov-avg-item ${cls || ""}">
      <div class="ov-avg-label">${escapeCell(label)}</div>
      <div class="ov-avg-value">${it.max > 0 ? fmt(it.score) : "—"}<small>${it.max > 0 ? " / " + fmt(it.max) : ""}</small></div>
      <div class="bar"><span class="bar-${barTier(ratio)}" style="width:${Math.round(ratio * 100)}%"></span></div>
      <div class="ov-avg-note">${extra || (it.max > 0 ? Math.round(ratio * 100) + " % від максимуму" : "немає даних")}</div>
    </div>`;
  };
  box.innerHTML =
    card("Загальний бал", total, "total", `найкращий: ${escapeCell(best.fullName)} — ${best.total}${best.totalMax ? " / " + best.totalMax : ""}`) +
    items.map((it) => card(it.name, it)).join("");
  if (note) note.textContent = `за ${list.length} завершеними тестами обраного періоду (без анульованих)`;
}

function renderOverviewWidgets() {
  if (!document.getElementById("section-overview")?.classList.contains("active")) return;
  try {
    renderOverviewLive();
    renderOverviewRecent();
    renderOverviewAverages();
  } catch (e) {
    console.error("Помилка блоків головної сторінки:", e);
  }
}

document.getElementById("ovRecent")?.addEventListener("click", (e) => {
  const row = e.target.closest("[data-ov-result]");
  if (row && typeof openStudentDialog === "function") openStudentDialog(row.dataset.ovResult);
});

// списки довантажуються у фоні — головну сторінку періодично перемальовуємо
setInterval(() => {
  if (!document.hidden) renderOverviewWidgets();
}, 5000);

// ===== Облікові записи адміністраторів =====
let adminAccounts = [];
let adminAccEditId = "";
let adminAccLoading = false;

function currentAdminId() {
  const u = adminIdentity.user;
  return u && u.id ? String(u.id) : "";
}

function adminRoleLabel(roleId) {
  const r = adminIdentity.roles.find((x) => x.id === roleId);
  return r ? r.label : roleId;
}

/** Ролі, які поточний адміністратор може призначати. */
function assignableAdminRoles() {
  const allowed = (adminIdentity.user && adminIdentity.user.assignableRoles) || [];
  return adminIdentity.roles.filter((r) => allowed.includes(r.id));
}

/** Список ролей у формі та довідник «Ролі та доступ» (після /auth/me). */
function renderAdminRoleControls() {
  const select = document.getElementById("adminAccRole");
  if (select) {
    const keep = select.dataset.pending || select.value || "admin";
    select.innerHTML = assignableAdminRoles()
      .map((r) => `<option value="${r.id}">${escapeCell(r.label)}</option>`)
      .join("");
    setAdminRoleSelect(keep);
  }
  const list = document.getElementById("adminRolesList");
  if (list) {
    const myRole = adminIdentity.user && adminIdentity.user.role;
    list.innerHTML = adminIdentity.roles
      .map(
        (r) => `<div class="role-item${r.id === myRole ? " mine" : ""}">
          <span class="pill pill-none">${escapeCell(r.label)}</span>
          <span class="role-item-desc">${escapeCell(r.description)}${r.id === myRole ? " <strong>Це ваша роль.</strong>" : ""}</span>
        </div>`
      )
      .join("");
  }
}

/** Виставляє роль у формі; якщо таку роль призначати не можна — показує її, але без вибору. */
function setAdminRoleSelect(roleId, locked) {
  const select = document.getElementById("adminAccRole");
  if (!select) return;
  select.dataset.pending = roleId;
  select.querySelectorAll("option[data-extra]").forEach((o) => o.remove());
  if (roleId && ![...select.options].some((o) => o.value === roleId)) {
    const o = document.createElement("option");
    o.value = roleId;
    o.textContent = adminRoleLabel(roleId);
    o.dataset.extra = "1";
    select.appendChild(o);
  }
  select.value = roleId;
  if (locked !== undefined) select.disabled = !!locked;
}

function renderAdminAccounts() {
  const body = document.getElementById("adminAccBody");
  const status = document.getElementById("adminAccListStatus");
  if (!body) return;
  const me = currentAdminId();
  if (!adminAccounts.length) {
    body.innerHTML = `<tr><td colspan="5" style="text-align:center; padding: 20px;">Адміністраторів ще не додано</td></tr>`;
  } else {
    body.innerHTML = adminAccounts
      .map((a) => {
        const isMe = me && me === a.id;
        return `<tr data-admin-id="${escapeCell(a.id)}">
          <td data-label="E-mail"><strong>${escapeCell(a.email)}</strong>${isMe ? `<span class="pill pill-good acc-you">це ви</span>` : ""}</td>
          <td data-label="Ім'я">${escapeCell(a.name || "—")}</td>
          <td data-label="Роль"><span class="pill pill-none">${escapeCell(a.roleLabel || adminRoleLabel(a.role))}</span></td>
          <td data-label="Створено">${escapeCell(formatDate(a.createdAt))}</td>
          <td data-label="Дії"><div class="row-actions">
            <button type="button" class="details-btn" data-admin-act="edit" ${a.canEdit === false ? 'disabled title="Цей обліковий запис змінює лише його власник"' : ""}>Змінити</button>
            <button type="button" class="delete-btn" data-admin-act="delete" ${isMe ? 'disabled title="Не можна видалити акаунт, під яким ви увійшли"' : a.canDelete === false ? 'disabled title="Цей обліковий запис видалити не можна"' : ""}>Видалити</button>
          </div></td>
        </tr>`;
      })
      .join("");
  }
  if (status) status.textContent = adminAccounts.length ? `Адміністраторів: ${adminAccounts.length}` : "";
}

async function loadAdminAccounts() {
  if (adminAccLoading) return;
  adminAccLoading = true;
  const status = document.getElementById("adminAccListStatus");
  try {
    const res = await fetch("/admin/admins");
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося отримати список");
    adminAccounts = Array.isArray(data.admins) ? data.admins : [];
    renderAdminAccounts();
  } catch (e) {
    console.error("Адміністратори:", e);
    if (status) status.textContent = "Помилка завантаження списку адміністраторів.";
  } finally {
    adminAccLoading = false;
  }
}

function setAdminAccForm(account) {
  adminAccEditId = account ? account.id : "";
  document.getElementById("adminAccEmail").value = account ? account.email : "";
  document.getElementById("adminAccName").value = account ? account.name || "" : "";
  // у захищеного запису e-mail і роль незмінні — поля лишаються для довідки
  const ownerRow = !!account && !!account.identityLocked;
  setAdminRoleSelect(account ? account.role : "admin", ownerRow);
  document.getElementById("adminAccEmail").readOnly = ownerRow;
  const pw = document.getElementById("adminAccPassword");
  pw.value = "";
  pw.required = !account;
  document.getElementById("adminAccPasswordLabel").textContent = account
    ? "Новий пароль (порожньо — не змінювати)"
    : "Пароль (щонайменше 8 символів)";
  document.getElementById("adminAccFormTitle").textContent = account ? `Зміна: ${account.email}` : "Новий адміністратор";
  document.getElementById("adminAccSave").textContent = account ? "Зберегти зміни" : "Додати адміністратора";
  document.getElementById("adminAccCancel").classList.toggle("hidden", !account);
  document.getElementById("adminAccStatus").textContent = "";
}

document.getElementById("adminAccCancel")?.addEventListener("click", () => setAdminAccForm(null));

document.getElementById("adminAccForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const status = document.getElementById("adminAccStatus");
  const saveBtn = document.getElementById("adminAccSave");
  const payload = {
    email: document.getElementById("adminAccEmail").value.trim(),
    password: document.getElementById("adminAccPassword").value,
    name: document.getElementById("adminAccName").value.trim(),
    role: document.getElementById("adminAccRole")?.value || "",
  };
  const editing = adminAccEditId;
  try {
    saveBtn.disabled = true;
    status.textContent = "Збереження...";
    const res = await fetch(editing ? `/admin/admins/${encodeURIComponent(editing)}` : "/admin/admins", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося зберегти");
    setAdminAccForm(null);
    showToast(editing ? "Зміни збережено" : "Адміністратора додано", "success");
    await loadAdminAccounts();
  } catch (err) {
    status.textContent = String(err.message || err);
  } finally {
    saveBtn.disabled = false;
  }
});

document.getElementById("adminAccBody")?.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-admin-act]");
  if (!btn) return;
  const id = btn.closest("tr")?.dataset.adminId || "";
  const account = adminAccounts.find((a) => a.id === id);
  if (!account) return;
  if (btn.dataset.adminAct === "edit") {
    setAdminAccForm(account);
    document.getElementById("adminAccEmail").focus();
    document.getElementById("adminAccForm").scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  if (!window.confirm(`Видалити адміністратора ${account.email}? Він більше не зможе увійти.`)) return;
  try {
    btn.disabled = true;
    const res = await fetch(`/admin/admins/${encodeURIComponent(id)}`, { method: "DELETE" });
    const data = await res.json();
    if (!res.ok || data.success === false) throw new Error(data.message || "Не вдалося видалити");
    if (adminAccEditId === id) setAdminAccForm(null);
    showToast("Адміністратора видалено", "success");
    await loadAdminAccounts();
  } catch (err) {
    btn.disabled = false;
    showToast(String(err.message || err), "error");
  }
});

async function loadOverviewStats() {
  try {
    const res = await fetch(withPeriod("/admin/stats"));
    const data = await res.json();
    if (res.ok && data.success && data.stats) {
      serverStats = data.stats;
      updateOverviewStats();
    }
  } catch (e) {
    console.error("Помилка завантаження лічильників:", e);
  }
}

// ===== Навігація розділів (якорі) =====
const SECTION_TITLES = {
  overview: "Огляд",
  "exam-gate": "Доступ учнів",
  "test-builder": "Створення тестів",
  sessions: "Активні сесії",
  timer: "Таймер",
  import: "Імпорт учнів",
  students: "Учні та акаунти",
  results: "Результати тестування",
  computers: "Комп'ютери",
  admins: "Адміністратори",
  tools: "Інструменти",
};

function sectionFromHash() {
  const raw = String(location.hash || "").replace(/^#\/?/, "").trim();
  if (document.getElementById("section-" + raw)) return raw;
  return "overview";
}

function showSection(sectionName) {
  if (!canOpenSection(sectionName)) sectionName = "overview";
  document.querySelectorAll(".section-page").forEach((s) => {
    s.classList.toggle("active", s.id === "section-" + sectionName);
  });
  if (typeof refreshBulkBar === "function") setTimeout(refreshBulkBar, 0);
  if (sectionName === "computers" && typeof loadComputers === "function") loadComputers();
  if (sectionName === "timer") {
    // групи комп'ютерів потрібні для фільтра «Кому»
    if (hasPerm("computers", "sessions.view") && typeof loadComputers === "function") loadComputers();
    if (typeof renderTimerTab === "function") renderTimerTab();
  }
  if (sectionName === "admins" && typeof loadAdminAccounts === "function") loadAdminAccounts();
  if (sectionName === "overview" && typeof renderOverviewWidgets === "function") renderOverviewWidgets();
  if (sectionName === "test-builder" && typeof window.tbOnShow === "function") window.tbOnShow();
  if (sectionName === "exam-gate" && typeof loadStudentVariantOptions === "function") loadStudentVariantOptions();
  if (sectionName === "students") setTimeout(() => typeof maybeLoadMoreStudents === "function" && maybeLoadMoreStudents(), 50);
  document.querySelectorAll(".sidebar-nav-btn").forEach((b) => {
    const isActive = b.dataset.section === sectionName;
    b.classList.toggle("active", isActive);
    if (isActive) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  const title = document.getElementById("currentSectionTitle");
  if (title) title.textContent = SECTION_TITLES[sectionName] || "Огляд";
}

function navigateToSection(sectionName) {
  if (!document.getElementById("section-" + sectionName)) return;
  if (!canOpenSection(sectionName)) {
    showToast("Ваша роль не має доступу до цього розділу", "error");
    return;
  }
  showSection(sectionName);
  const target = "#" + sectionName;
  if (location.hash !== target) {
    try {
      history.replaceState(null, "", target);
    } catch (_) {
      location.hash = target;
    }
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

window.addEventListener("hashchange", () => {
  closeSidebar();
  showSection(sectionFromHash());
});

function openSidebar() {
  document.body.classList.add("sidebar-open");
}

function closeSidebar() {
  document.body.classList.remove("sidebar-open");
}

// ===== Сгортання сайдбару =====
const SIDEBAR_KEY = "nmt-sidebar-collapsed";

function applyCollapsedSidebar(collapsed) {
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  try {
    localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
  } catch (_) {}
}

function toggleSidebar() {
  if (window.matchMedia("(max-width: 1000px)").matches) {
    document.body.classList.toggle("sidebar-open");
  } else {
    applyCollapsedSidebar(!document.body.classList.contains("sidebar-collapsed"));
  }
}

function initSidebar() {
  let saved = false;
  try {
    saved = localStorage.getItem(SIDEBAR_KEY) === "1";
  } catch (_) {}
  const isDesktop = !window.matchMedia("(max-width: 1000px)").matches;
  if (isDesktop && saved) applyCollapsedSidebar(true);

  document.querySelectorAll(".sidebar-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      navigateToSection(btn.dataset.section);
      closeSidebar();
    });
  });
  document.querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", () => {
      navigateToSection(el.dataset.goto || "");
      closeSidebar();
    });
  });

  const sidebarToggle = document.getElementById("sidebarToggle");
  if (sidebarToggle) sidebarToggle.addEventListener("click", toggleSidebar);
  const sidebarOverlay = document.getElementById("sidebarOverlay");
  if (sidebarOverlay) sidebarOverlay.addEventListener("click", closeSidebar);
}

// ===== Поточний акаунт адміністратора (сайдбар) =====
// Дані — з окремого запису "adminUser", який зберігає вхід адміністратора. Спільний запис "user"
// перезаписується учнівським входом у цьому ж браузері, тому береться лише якщо це не учень.
(function renderSidebarAccount() {
  const box = document.getElementById("sidebarAccount");
  if (!box) return;
  const read = (key) => {
    try {
      const v = JSON.parse(localStorage.getItem(key) || "null");
      return v && typeof v === "object" ? v : null;
    } catch (_) {
      return null;
    }
  };
  const isStaff = (u) => !!u && String(u.role || "student").trim().toLowerCase() !== "student";
  const shared = read("user");
  const user = read("adminUser") || (isStaff(shared) ? shared : null);
  if (!user) {
    box.classList.add("hidden");
    return;
  }
  const login = String(user.username || user.login || "").trim();
  const fullName = `${user.surname || ""} ${user.name || ""}`.trim() || login || "Адміністратор";
  const role = String(user.role || "").trim().toLowerCase();
  const roleLabel = user.roleLabel || (role === "admin" ? "адміністратор" : role);
  const sub = [login && login !== fullName ? login : "", roleLabel].filter(Boolean).join(" · ");
  // будь-який з елементів може бути прибраний з розмітки — блок не має ламати решту сторінки
  const avatar = document.getElementById("sidebarAccountAvatar");
  if (avatar) {
    avatar.textContent = initials(fullName);
    avatar.style.setProperty("--h", avatarHue(fullName));
  }
  const nameEl = document.getElementById("sidebarAccountName");
  if (nameEl) nameEl.textContent = fullName;
  const subEl = document.getElementById("sidebarAccountSub");
  if (subEl) subEl.textContent = sub;
  box.title = `Поточний акаунт: ${fullName}${sub ? " (" + sub + ")" : ""}`;
})();

// ===== Модалка виходу =====
const logoutModal = document.getElementById("logoutModal");
const logoutBtn = document.getElementById("logoutBtn");
const logoutCancelBtn = document.getElementById("logoutCancelBtn");
const logoutConfirmBtn = document.getElementById("logoutConfirmBtn");

function openLogoutModal() {
  if (!logoutModal) return;
  logoutModal.classList.add("open");
}

function closeLogoutModal() {
  if (!logoutModal) return;
  logoutModal.classList.remove("open");
}

logoutBtn?.addEventListener("click", openLogoutModal);
logoutCancelBtn?.addEventListener("click", closeLogoutModal);
if (logoutModal) {
  logoutModal.addEventListener("click", (e) => {
    if (e.target === logoutModal) closeLogoutModal();
  });
}
logoutConfirmBtn?.addEventListener("click", async () => {
  try {
    await nativeFetch("/logout", { method: "POST" }); // завершує серверну сесію адмінки
  } catch (_) {}
  try {
    localStorage.removeItem("user");
    localStorage.removeItem("adminUser");
    localStorage.removeItem("currentSessionId");
    localStorage.removeItem("currentBlock");
  } catch (_) {}
  window.location.href = "/";
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeLogoutModal();
});

// ===== Сповіщення =====
let toastTimer = null;
function showToast(message, type) {
  const toast = document.getElementById("toast");
  if (!toast) {
    window.alert(message);
    return;
  }
  toast.textContent = message;
  toast.className = "toast show" + (type === "error" ? " error" : type === "success" ? " success" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.className = "toast";
  }, 4200);
}

// ===== Тема оформлення =====
const THEME_KEY = "nmt-admin-theme";

function getInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch (_) {}
  return "dark";
}

function applyAdminTheme(theme) {
  const root = document.documentElement;
  root.classList.add("theme-anim");
  root.classList.toggle("dark", theme === "dark");
  root.classList.toggle("light", theme !== "dark");
  const icon = document.querySelector("#themeToggleBtn [data-theme-icon]");
  if (icon) {
    icon.innerHTML =
      theme === "dark"
        ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'
        : '<circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="6.34" y2="17.66"/><line x1="17.66" y1="6.34" x2="19.07" y2="4.93"/>';
  }
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch (_) {}
  setTimeout(() => root.classList.remove("theme-anim"), 320);
}

function toggleAdminTheme() {
  const current = document.documentElement.classList.contains("dark") ? "dark" : "light";
  applyAdminTheme(current === "dark" ? "light" : "dark");
}

document.getElementById("themeToggleBtn")?.addEventListener("click", toggleAdminTheme);

applyAdminTheme(getInitialTheme());
initSidebar();
applyPermissions();
showSection(sectionFromHash());
refreshAdminIdentity();
// роль могли змінити, поки вкладка була у фоні
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshAdminIdentity();
});

