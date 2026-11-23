/**
 * Пробне НМТ — одна сторінка, усі завдання, без фреймворків.
 * Не використовує correct / correctAnswer у логіці відображення.
 */

console.log("TEST JS LOADED: 2026-04-18 task6-raccoon-v2");
window.TEST_UI_DEBUG_VERSION = "2026-04-18 task6-raccoon-v2";

/* eslint-disable no-var */

var currentBlock;
var currentSubject;
var subjectsInBlock;
var questions;
var savedAnswers;
var draftAnswers;
var sessionId;
var studentId;

(function () {
  let electiveDisplayName = "";
  /** Однопредметний варіант: у сесії лише питання одного предмета, без розбиття на етапи. */
  let singleSubjectMode = false;
  let singleSubjectSlug = "";
  let allQuestions = [];
  let blockQuestions = [];
  let visibleQuestions = [];
  let timeLeftSeconds = 7200;
  /** legacy — один відлік 2 год для службових акаунтів; student — окремі 120 хв на етап */
  let timerMode = "legacy";
  let timerPhase = "block1";
  let block1ExpiredAnnounced = false;
  let studentTimerResyncId = null;
  let lastTimerUpdatedAt = null;
  let toastHideTimerId = null;
  let sessionClosedHandled = false;
  let breakContinueBound = false;
  let timerInterval = null;
  let saveQueue = Promise.resolve();
  let activeNavIndex = 0;
  let observer = null;
  let fullscreenExitInFlight = false;
  let testAnnulledByFullscreen = false;
  let antiCheatFsHandler = null;
  let antiCheatEnabled = false;
  /** Останній знімок session з GET /session для fullscreen (лічильник порушень тощо). */
  let fullscreenSessionRow = null;

  const user = safeJsonParse(localStorage.getItem("user"));
  studentId = user && String(user.id || user._id || "").trim();
  if (!studentId) {
    window.location.href = "/index.html";
    return;
  }
  draftAnswers = {};

  /* Заборона браузерного перекладу сторінки тесту та контекстного меню (ПКМ) */
  (function lockTestPage() {
    const root = document.documentElement;
    root.setAttribute("translate", "no");
    root.classList.add("notranslate");
    if (document.body) document.body.classList.add("notranslate");
    document.addEventListener(
      "contextmenu",
      (event) => {
        event.preventDefault();
        return false;
      },
      { capture: true }
    );
  })();

  const els = {
    sessionStarter: document.getElementById("sessionStarter"),
    testShell: document.getElementById("testShell"),
    sessionWindow1Hint: document.getElementById("sessionWindow1Hint"),
    electiveInfoBlock: document.getElementById("electiveInfoBlock"),
    electiveRadioList: document.getElementById("electiveRadioList"),
    electiveUnavailableNote: document.getElementById("electiveUnavailableNote"),
    confirmElectiveBtn: document.getElementById("confirmElectiveBtn"),
    topTitle: document.getElementById("topTitle"),
    blockLabel: document.getElementById("blockLabel"),
    timer: document.getElementById("timer"),
    finishBtn: document.getElementById("finishBtn"),
    subjectTabs: document.getElementById("subjectTabs"),
    questionsContainer: document.getElementById("questionsContainer"),
    questionNavGrid: document.getElementById("questionNavGrid"),
    errorBanner: document.getElementById("errorBanner"),
    networkWarningBanner: document.getElementById("networkWarningBanner"),
    testToast: document.getElementById("testToast"),
    studentDisplayName: document.getElementById("studentDisplayName"),
    imagePreviewOverlay: document.getElementById("imagePreviewOverlay"),
    imagePreviewImg: document.getElementById("imagePreviewImg"),
    imagePreviewCloseBtn: document.getElementById("imagePreviewCloseBtn"),
  };

  let selectedElective = localStorage.getItem("selectedSubject") || "";

  /** Slug предмета (як у Mongo Subject) → назва для UI та фільтра blockQuestions */
  const ELECTIVE_SLUG_TO_DISPLAY = {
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

  /** Для таблиці результатів (ключі як у відповіді /finish-session) */
  const SUBJECT_SLUG_TO_LABEL = { ...ELECTIVE_SLUG_TO_DISPLAY };

  function electiveDisplayFromSlug(slug) {
    const s = String(slug || "").trim().toLowerCase();
    return ELECTIVE_SLUG_TO_DISPLAY[s] || "";
  }

  /** Узгоджує slug (`english`) з назвою табу (`Англійська мова`) для фільтра видимих питань. */
  function normalizeSubjectToTabName(subj) {
    const s = String(subj || "").trim();
    if (!s) return "";
    const lower = s.toLowerCase();
    if (ELECTIVE_SLUG_TO_DISPLAY[lower]) return ELECTIVE_SLUG_TO_DISPLAY[lower];
    const byValue = Object.keys(ELECTIVE_SLUG_TO_DISPLAY).find(
      (k) => ELECTIVE_SLUG_TO_DISPLAY[k] === s
    );
    return byValue ? ELECTIVE_SLUG_TO_DISPLAY[byValue] : s;
  }

  function subjectMatchesCurrentTab(q, tabDisplayName) {
    return normalizeSubjectToTabName(q.subject) === normalizeSubjectToTabName(tabDisplayName);
  }

  function isEnglishSubject(q) {
    if (!q || q.subject == null) return false;
    const s = String(q.subject).trim();
    if (s === "Англійська мова") return true;
    return s.toLowerCase() === "english";
  }

  /** Контейнерні питання англійської (без окремого бала у зведенні) — як на бекенді */
  function isEnglishContainerQuestion(q) {
    if (!q || !isEnglishSubject(q)) return false;
    const id = String(q.id || "").toLowerCase();
    return /^english_task\d+$/.test(id);
  }

  function openImagePreview(src, altText) {
    if (!els.imagePreviewOverlay || !els.imagePreviewImg) return;
    const safeSrc = String(src || "").trim();
    if (!safeSrc) return;
    els.imagePreviewImg.src = safeSrc;
    els.imagePreviewImg.alt = String(altText || "");
    els.imagePreviewOverlay.classList.remove("hidden");
    document.body.classList.add("image-preview-open");
  }

  function closeImagePreview() {
    if (!els.imagePreviewOverlay || !els.imagePreviewImg) return;
    els.imagePreviewOverlay.classList.add("hidden");
    els.imagePreviewImg.removeAttribute("src");
    document.body.classList.remove("image-preview-open");
  }

  function bindImagePreview() {
    if (!els.questionsContainer) return;
    els.questionsContainer.addEventListener("click", (event) => {
      const img = event.target && event.target.closest ? event.target.closest("img") : null;
      if (!img || !els.questionsContainer.contains(img)) return;
      const src = img.getAttribute("src");
      if (!src) return;
      event.preventDefault();
      event.stopPropagation();
      openImagePreview(src, img.getAttribute("alt") || "");
    });
    els.imagePreviewCloseBtn?.addEventListener("click", closeImagePreview);
    els.imagePreviewOverlay?.addEventListener("click", (event) => {
      if (event.target === els.imagePreviewOverlay) closeImagePreview();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (els.imagePreviewOverlay && !els.imagePreviewOverlay.classList.contains("hidden")) {
        closeImagePreview();
      }
    });
  }

  /**
   * Вікно 2: список як у бланку НМТ (9 позицій). У пробній базі підключені лише предмети з питаннями в Mongo.
   * Решта — disabled (без зміни схеми Question до появи банків).
   */
  const ELECTIVE_CHOICES = [
    { slug: "biology", label: "Біологія", available: true },
    { slug: "geography", label: "Географія", available: true },
    { slug: "physics", label: "Фізика", available: true },
    { slug: "chemistry", label: "Хімія", available: true },
    { slug: "ukr_literature", label: "Українська література", available: true },
    { slug: "english", label: "Англійська мова", available: true },
    { slug: "french", label: "Французька мова", available: false },
    { slug: "german", label: "Німецька мова", available: false },
    { slug: "spanish", label: "Іспанська мова", available: false },
  ];

  /** Як у helpers/accountFlags.js — службові логіни без anti-cheat і з повним списком предметів. */
  const SERVICE_ACCOUNT_LOGINS = new Set(["admin", "test", "dev", "tester"]);

  function isServiceTestAccount() {
    const u = safeJsonParse(localStorage.getItem("user")) || {};
    const login = String(u.username || u.login || "").trim().toLowerCase();
    if (SERVICE_ACCOUNT_LOGINS.has(login)) return true;
    const role = u.role != null ? String(u.role).trim().toLowerCase() : "";
    return role !== "" && role !== "student";
  }

  /**
   * Учні з призначеним electiveSubject — лише він; службові акаунти — усі доступні предмети блоку 2.
   */
  function getElectiveChoicesForUser() {
    if (isServiceTestAccount()) return ELECTIVE_CHOICES;
    const u = safeJsonParse(localStorage.getItem("user")) || {};
    const preset = String(u.electiveSubject || "").trim().toLowerCase();
    if (!preset) return ELECTIVE_CHOICES;
    const match = ELECTIVE_CHOICES.filter((c) => c.slug === preset && c.available);
    if (match.length === 1) return match;
    return ELECTIVE_CHOICES;
  }

  function buildElectiveRadios() {
    if (!els.electiveRadioList) return;
    els.electiveRadioList.innerHTML = "";
    const name = "electiveSubjectChoice";
    const u = safeJsonParse(localStorage.getItem("user")) || {};
    const preset = String(u.electiveSubject || "").trim().toLowerCase();

    // В однопредметному варіанті учень не обирає електив: предмет уже заданий адміністратором.
    if (u.singleSubjectMode && u.singleSubject) {
      const input = document.createElement("input");
      input.type = "radio";
      input.name = name;
      input.value = String(u.singleSubject).trim().toLowerCase();
      input.id = "elective_single_subject";
      input.checked = true;
      const label = document.createElement("label");
      label.className = "elective-option";
      label.setAttribute("for", input.id);
      const span = document.createElement("span");
      span.textContent =
        "Предмет варіанта: " +
        (electiveDisplayFromSlug(u.singleSubject) || String(u.singleSubject));
      label.appendChild(input);
      label.appendChild(span);
      els.electiveRadioList.appendChild(label);
      if (els.confirmElectiveBtn) els.confirmElectiveBtn.disabled = false;
      if (els.electiveUnavailableNote) {
        els.electiveUnavailableNote.textContent =
          "Цей варіант містить питання лише одного предмета. Вибір предмета не потрібен — натисніть «Почати тест».";
        els.electiveUnavailableNote.classList.remove("hidden");
      }
      return;
    }

    const choices = getElectiveChoicesForUser();

    choices.forEach((opt, i) => {
      const id = `elective_${opt.slug}`;
      const label = document.createElement("label");
      label.className = "elective-option" + (opt.available ? "" : " elective-option--disabled");
      label.setAttribute("for", id);

      const input = document.createElement("input");
      input.type = "radio";
      input.name = name;
      input.value = opt.slug;
      input.id = id;
      if (!opt.available) input.disabled = true;
      else {
        input.addEventListener("change", () => {
          if (els.confirmElectiveBtn) els.confirmElectiveBtn.disabled = false;
        });
      }

      if (opt.available && preset === opt.slug) {
        input.checked = true;
      }

      const span = document.createElement("span");
      span.textContent = opt.label;

      label.appendChild(input);
      label.appendChild(span);
      els.electiveRadioList.appendChild(label);
    });

    const hasChecked =
      els.electiveRadioList.querySelector(`input[name="${name}"]:checked:not(:disabled)`);
    if (els.confirmElectiveBtn) els.confirmElectiveBtn.disabled = !hasChecked;

    if (els.electiveUnavailableNote) {
      const locked = choices.length === 1 && preset;
      els.electiveUnavailableNote.textContent = locked
        ? "Предмет за вибором призначено для вашого акаунта. Натисніть «Почати тест», щоб розпочати сесію."
        : "Сірі пункти поки недоступні в цій симуляції (немає банку питань). Оберіть один із доступних предметів.";
      els.electiveUnavailableNote.classList.remove("hidden");
    }
  }

  function getSelectedElectiveSlug() {
    const el = document.querySelector(
      '#electiveRadioList input[name="electiveSubjectChoice"]:checked'
    );
    return el && !el.disabled ? String(el.value).trim().toLowerCase() : "";
  }

  function initStudentStage1CodeUi() {
    const wrap = document.getElementById("studentStage1CodeWrap");
    if (!wrap) return;
    if (isServiceTestAccount()) wrap.classList.add("hidden");
    else wrap.classList.remove("hidden");
  }

  function initElectiveWindow2() {
    const u = safeJsonParse(localStorage.getItem("user")) || {};
    const variantNum = normalizeVariantNumber(u.variant);
    const fullName = `${String(u.surname || "").trim()} ${String(u.name || "").trim()}`.trim() || "—";
    const electiveSlug = String(u.electiveSubject || "").trim().toLowerCase();
    const electiveDisplay = electiveDisplayFromSlug(electiveSlug) || "—";
    const startedAtText = new Date().toLocaleString("uk-UA");
    const modeOn = !!u.singleSubjectMode;

    // В однопредметному варіанті на стартовому екрані лишаємо лише дані учня, час і код доступу.
    if (els.electiveInfoBlock) els.electiveInfoBlock.hidden = modeOn;
    if (els.sessionWindow1Hint) {
      els.sessionWindow1Hint.textContent = modeOn
        ? `ПІБ: ${fullName}. Дата та час початку тесту: ${startedAtText}.`
        : `Варіант бланка НМТ: ${variantNum}. ПІБ: ${fullName}. Предмет за вибором: ${electiveDisplay}. Дата та час початку тесту: ${startedAtText}. Натисніть «Почати тест».`;
    }
    if (els.confirmElectiveBtn) {
      els.confirmElectiveBtn.textContent = "Почати тест";
    }
    buildElectiveRadios();
  }

  /* ---------- bootstrap ---------- */

  initElectiveWindow2();
  initStudentStage1CodeUi();
  const urlSession = new URLSearchParams(window.location.search).get("sessionId");
  const storedSession = localStorage.getItem("currentSessionId");
  sessionId = urlSession || storedSession;

  if (sessionId) {
    loadTestUi();
  } else {
    els.testShell.classList.add("hidden");
    els.sessionStarter.classList.remove("hidden");
  }

  if (els.confirmElectiveBtn) els.confirmElectiveBtn.addEventListener("click", onConfirmElectiveAndStartSession);
  els.finishBtn.addEventListener("click", onFinishClick);
  initRefMaterialsOverlay();

  /** Довідники відкриваються в iframe на сторінці тесту — вкладка не змінюється, fullscreen не вимикається. */
  function initRefMaterialsOverlay() {
    const overlay = document.getElementById("refMaterialsOverlay");
    const frame = document.getElementById("refMaterialsFrame");
    const closeBtn = document.getElementById("refMaterialsCloseBtn");
    const nav = document.getElementById("refNavBar");
    if (!overlay || !frame || !nav) return;

    function closeRefOverlay() {
      overlay.classList.add("hidden");
      overlay.setAttribute("aria-hidden", "true");
      try {
        frame.src = "about:blank";
      } catch (_e) {}
    }

    function openRefOverlay(url) {
      frame.src = url;
      overlay.classList.remove("hidden");
      overlay.setAttribute("aria-hidden", "false");
    }

    window.addEventListener("message", (ev) => {
      try {
        if (!ev.data || ev.data.type !== "nmt-close-ref") return;
        closeRefOverlay();
      } catch (_e) {}
    });

    closeBtn?.addEventListener("click", closeRefOverlay);

    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        if (overlay.classList.contains("hidden")) return;
        e.preventDefault();
        e.stopPropagation();
        closeRefOverlay();
      },
      true
    );

    nav.addEventListener("click", (e) => {
      const a = e.target.closest("a.ref-nav__link");
      if (!a) return;
      const raw = (a.getAttribute("href") || "").trim();
      if (!raw) return;

      const pathOnly = raw.split("?")[0].split("#")[0];
      if (pathOnly === "/test.html" || pathOnly.endsWith("/test.html")) {
        e.preventDefault();
        closeRefOverlay();
        return;
      }

      if (raw.startsWith("/ref/")) {
        e.preventDefault();
        openRefOverlay(new URL(raw, window.location.origin).href);
      }
    });
  }

  /* ---------- session start: Вікно 2 → POST /start-session ---------- */

  /** 1 і 2 — вбудовані бланки, 3+ — варіанти з адмінки; некоректне значення трактується як 1. */
  function normalizeVariantNumber(v) {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= 999 ? n : 1;
  }

  /** Варіант учня задає адміністратор: беремо його з сесії, а не з того, що збереглося в браузері при вході. */
  function syncUserVariantFromSession(session) {
    if (isServiceTestAccount() || !session) return;
    const v = Number(session.variant);
    if (!Number.isInteger(v) || v < 1) return;
    const u = safeJsonParse(localStorage.getItem("user"));
    if (!u) return;
    let changed = false;
    if (Number(u.variant) !== v) {
      u.variant = v;
      changed = true;
    }
    // Адміністратор міг увімкнути режим після входу — завжди беремо актуальні прапорці з сесії.
    if (typeof session.singleSubjectMode === "boolean" && u.singleSubjectMode !== session.singleSubjectMode) {
      u.singleSubjectMode = session.singleSubjectMode;
      changed = true;
    }
    if (typeof session.singleSubject === "string" && u.singleSubject !== session.singleSubject) {
      u.singleSubject = session.singleSubject;
      changed = true;
    }
    if (changed) localStorage.setItem("user", JSON.stringify(u));
  }

  async function onConfirmElectiveAndStartSession() {
    const slug = getSelectedElectiveSlug();
    const display = electiveDisplayFromSlug(slug);
    const u = safeJsonParse(localStorage.getItem("user")) || {};
    const variant = normalizeVariantNumber(u.variant);
    // В однопредметному варіанті електив учня не впливає на склад тесту.
    const modeOn = !!u.singleSubjectMode;
    const modeDisplay = modeOn ? electiveDisplayFromSlug(u.singleSubject) : "";

    if ((!slug || !display) && !modeOn) {
      alert("Для акаунта не призначено предмет за вибором. Зверніться до адміністратора.");
      return;
    }

    /* Не записуємо electiveSubject у кеш user у localStorage — це змушувало наступний візит
       показувати один предмет. Вибір передаємо лише в POST /start-session; сервер перевіряє профіль. */
    selectedElective = display || modeDisplay || "";
    localStorage.setItem("selectedSubject", selectedElective);

    let stage1AccessCode = "";
    if (!isServiceTestAccount()) {
      stage1AccessCode = String(document.getElementById("studentStage1CodeInput")?.value || "").trim();
      if (!stage1AccessCode) {
        alert("Введіть код доступу до першого етапу.");
        return;
      }
    }

    /* До першого await збережено user activation від кліку — інакше браузер блокує fullscreen після перезавантаження */
    if (!isServiceTestAccount()) {
      try {
        if (!getFullscreenElementNow()) {
          void requestTestFullscreen();
        }
      } catch (_e) {}
    }

    els.confirmElectiveBtn.disabled = true;
    try {
      const res = await fetch("/start-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: studentId,
          electiveSubject: slug,
          variant,
          ...(isServiceTestAccount() ? {} : { accessCode: stage1AccessCode }),
          computerNumber: (function () {
            try {
              return localStorage.getItem("nmt-computer") || "";
            } catch (_) {
              return "";
            }
          })(),
          deviceId: (function () {
            try {
              return localStorage.getItem("nmt-device") || "";
            } catch (_) {
              return "";
            }
          })(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.session) {
        throw new Error(data.message || "Не вдалося створити сесію");
      }
      sessionId = data.session.id;
      syncUserVariantFromSession(data.session);
      localStorage.setItem("currentSessionId", sessionId);
      localStorage.setItem("currentBlock", "1");
      const next = new URL(window.location.href);
      next.searchParams.set("sessionId", sessionId);
      history.replaceState({}, "", next.toString());
      await loadTestUi();
    } catch (e) {
      console.error(e);
      alert(e.message || "Помилка старту");
      els.confirmElectiveBtn.disabled = false;
    }
  }

  /* ---------- load data ---------- */

  function clearStudentResync() {
    if (studentTimerResyncId) {
      clearInterval(studentTimerResyncId);
      studentTimerResyncId = null;
    }
  }

  function bindBreakContinueIfNeeded() {
    if (breakContinueBound) return;
    breakContinueBound = true;
    const btn = document.getElementById("breakContinueBtn");
    const input = document.getElementById("breakAccessCodeInput");
    btn?.addEventListener("click", async () => {
      const code = String(input?.value || "").trim();
      if (!code) {
        alert("Введіть код доступу до другого етапу.");
        return;
      }
      /* До await збережено user activation — fullscreen після перерви без перезавантаження */
      if (!isServiceTestAccount()) {
        try {
          if (!getFullscreenElementNow()) {
            void requestTestFullscreen();
          }
        } catch (_e) {}
      }
      btn.disabled = true;
      try {
        const res = await fetch("/start-block2", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, accessCode: code }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
        document.getElementById("breakScreen")?.classList.add("hidden");
        await loadTestUi();
      } catch (e) {
        alert(e.message || "Не вдалося розпочати другий етап");
      } finally {
        btn.disabled = false;
      }
    });
  }

  async function loadTestUi() {
    els.sessionStarter.classList.add("hidden");

    try {
      const fetchOpts = { cache: "no-store" };
      const sessionRes = await fetch(`/session/${sessionId}`, fetchOpts);
      const sessionPayload = await sessionRes.json();
      if (sessionRes.ok && sessionPayload.success) syncUserVariantFromSession(sessionPayload.session);
      const uV = safeJsonParse(localStorage.getItem("user")) || {};
      const clientVariant = normalizeVariantNumber(uV.variant);

      if (!sessionRes.ok || !sessionPayload.success) {
        throw new Error("Сесію не знайдено");
      }
      singleSubjectMode = !!sessionPayload.session?.singleSubjectMode;
      singleSubjectSlug = String(sessionPayload.session?.singleSubject || "");
      if (sessionPayload.session && (sessionPayload.session.isFinished || sessionPayload.session.status === "finished")) {
        handleSessionClosed("Сесію вже завершено адміністратором.");
        return;
      }

      setSessionPaused(!!(sessionPayload.timer && sessionPayload.timer.paused));

      if (!isServiceTestAccount() && sessionPayload.session && sessionPayload.session.inBreak === true) {
        electiveDisplayName = selectedElective || "";
        timerMode = "student";
        timerPhase = "break";
        els.testShell.classList.add("hidden");
        document.getElementById("breakScreen")?.classList.remove("hidden");
        bindBreakContinueIfNeeded();
        return;
      }

      document.getElementById("breakScreen")?.classList.add("hidden");
      els.testShell.classList.remove("hidden");

      const questionsRes = await fetch(
        `/questions?sessionId=${encodeURIComponent(sessionId)}&clientVariant=${clientVariant}`,
        fetchOpts
      );
      const rawQuestions = await questionsRes.json();

      if (!Array.isArray(rawQuestions)) {
        throw new Error("Некоректні питання");
      }

      electiveDisplayName = singleSubjectMode
        ? electiveDisplayFromSlug(singleSubjectSlug) || selectedElective || inferElectiveFromQuestions(rawQuestions)
        : selectedElective || inferElectiveFromQuestions(rawQuestions);

      allQuestions = rawQuestions.map(stripSensitiveFields);
      console.log("LOADED QUESTIONS count:", allQuestions.length);
      const ukrDbg = allQuestions.filter((q) => String(q.id || "").startsWith("ukr_language"));
      console.log(
        "UKR QUESTIONS SAMPLE:",
        ukrDbg.slice(0, 8).map((q) => ({
          id: q.id,
          type: q.type,
          questionFormat: q.questionFormat,
          hasOptionHtml: !!(q.optionHtml && q.optionHtml.some((h) => h != null && String(h).trim() !== "")),
          matchLayout: q.matchLayout,
          image: q.image,
          images: q.images,
          questionLen: typeof q.question === "string" ? q.question.length : 0,
        }))
      );
      savedAnswers = mergeAnswers(sessionPayload.answers, loadLocalAnswers());
      draftAnswers = {};

      currentBlock = Number(sessionPayload.session?.currentBlock || localStorage.getItem("currentBlock") || 1);
      localStorage.setItem("currentBlock", String(currentBlock));
      if (sessionPayload.timer && typeof sessionPayload.timer.timeLeftSeconds === "number") {
        timeLeftSeconds = sessionPayload.timer.timeLeftSeconds;
      }
      timerMode = sessionPayload.timer?.timerMode || "legacy";
      timerPhase = sessionPayload.timer?.phase || (currentBlock === 2 ? "block2" : "block1");
      lastTimerUpdatedAt = sessionPayload.timer?.timerUpdatedAt
        ? String(sessionPayload.timer.timerUpdatedAt)
        : null;
      block1ExpiredAnnounced = false;

      // Усі питання однопредметного варіанта вже належать одному предмету — показуємо їх усі,
      // не застосовуючи фільтр «блок 1 / блок 2 + електив».
      blockQuestions = singleSubjectMode
        ? allQuestions.slice()
        : filterQuestionsForBlock(allQuestions, currentBlock, electiveDisplayName);
      subjectsInBlock = uniqueSubjectsInOrder(blockQuestions);
      currentSubject = subjectsInBlock[0] || "";

      const uMeta = safeJsonParse(localStorage.getItem("user")) || {};
      if (els.studentDisplayName) {
        const nm = [uMeta.surname, uMeta.name].filter(Boolean).join(" ").trim();
        els.studentDisplayName.textContent = nm || uMeta.username || "";
      }

      renderSubjectTabs();
      renderMain();
      startTimerDisplay();
      void initFullscreenAntiCheat(sessionPayload.session);
    } catch (err) {
      console.error(err);
      showError(String(err.message || err));
    }
  }

  function inferElectiveFromQuestions(list) {
    const found = list.find((q) => Number(q.block) === 2 && q.subject && q.subject !== "Історія України");
    return found ? found.subject : "";
  }

  function showError(msg) {
    if (els.errorBanner) {
      els.errorBanner.textContent = msg;
      els.errorBanner.classList.remove("hidden");
    }
  }

  function showToast(msg) {
    if (!els.testToast) return;
    els.testToast.textContent = String(msg || "");
    els.testToast.classList.remove("hidden");
    if (toastHideTimerId) clearTimeout(toastHideTimerId);
    toastHideTimerId = setTimeout(() => {
      if (!els.testToast) return;
      els.testToast.classList.add("hidden");
    }, 4200);
  }

  function setNetworkWarningVisible(visible) {
    if (!els.networkWarningBanner) return;
    els.networkWarningBanner.classList.toggle("hidden", !visible);
  }

  function bindNetworkStatusWarning() {
    const syncNetworkBanner = () => {
      const online = typeof navigator.onLine === "boolean" ? navigator.onLine : true;
      setNetworkWarningVisible(!online);
    };
    window.addEventListener("offline", syncNetworkBanner);
    window.addEventListener("online", syncNetworkBanner);
    syncNetworkBanner();
  }

  function handleSessionClosed(msg) {
    if (sessionClosedHandled) return;
    sessionClosedHandled = true;
    stopTestTimer();
    try {
      localStorage.removeItem(`answers_${sessionId}`);
      localStorage.removeItem("currentSessionId");
      localStorage.removeItem("currentBlock");
    } catch (_) {}
    window.alert(msg || "Сесію завершено адміністратором.");
    window.location.href = "/index.html";
  }

  function applyGlobals() {
    questions = visibleQuestions;
    window.currentBlock = currentBlock;
    window.currentSubject = currentSubject;
    window.subjectsInBlock = subjectsInBlock;
    window.questions = visibleQuestions;
    window.savedAnswers = savedAnswers;
    window.draftAnswers = draftAnswers;
    window.sessionId = sessionId;
    window.studentId = studentId;
  }

  /* ---------- block / subject filter ---------- */

  function filterQuestionsForBlock(all, blockNum, electiveName) {
    return all.filter((q) => {
      if (Number(q.block) !== Number(blockNum)) return false;
      if (Number(blockNum) === 1) {
        const s = normalizeSubjectToTabName(q.subject);
        return s === "Українська мова" || s === "Математика";
      }
      if (Number(blockNum) === 2) {
        if (normalizeSubjectToTabName(q.subject) === "Історія України") return true;
        if (electiveName && subjectMatchesCurrentTab(q, electiveName)) return true;
        return false;
      }
      return true;
    });
  }

  function uniqueSubjectsInOrder(arr) {
    const seen = new Set();
    const out = [];
    for (const q of arr) {
      const s = normalizeSubjectToTabName(q.subject) || String(q.subject || "").trim();
      if (!s) continue;
      if (!seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return out;
  }

  function stripSensitiveFields(q) {
    const copy = { ...q };
    delete copy.correct;
    delete copy.correctAnswer;
    return copy;
  }

  function isHtmlQuestion(question) {
    return question.questionFormat === "html";
  }

  /** Укр. мова: якщо API не передав questionFormat, але в умові вже є HTML — рендерити як innerHTML (інакше textContent скидає <u>, <em> тощо). */
  function ukrLanguageStemHasMarkup(question) {
    if (!question || normalizeSubjectToTabName(question.subject) !== "Українська мова") return false;
    return /<[a-z/!]/i.test(String(question.question || "").trim());
  }

  function isChemistrySubject(question) {
    return question && question.subject === "Хімія";
  }

  /** Обидва варіанти бланка: плоский текст умови проходить через setPhysicsPlainOrRich (не лише variant 2). */
  function isPhysicsSubject(question) {
    return question && question.subject === "Фізика";
  }

  function isMathSubject(question) {
    return question && question.subject === "Математика";
  }

  function toUnicodeSubDigits(numStr) {
    const SUB = "₀₁₂₃₄₅₆₇₈₉";
    return String(numStr)
      .split("")
      .map((c) => (/^\d$/.test(c) ? SUB[parseInt(c, 10)] || c : c))
      .join("");
  }

  /**
   * Підготовка плоского фізичного тексту: індекси х₁, Е₁, t² (t2 після коефіцієнта), далі — хімічний форматер (Hg, заряди ^n тощо).
   */
  function applyPhysicsPlainTransforms(text) {
    let s = String(text);
    s = s.replace(/,(\d)t2\b/g, ",$1t^2");
    s = s.replace(/(^|[\s(+=\-])t2\b/g, "$1t^2");
    s = s.replace(/(^|[\s(+=\-])([xх])(\d+)(?![0-9])/gi, (m, pre, letter, digits) => {
      return pre + letter + toUnicodeSubDigits(digits);
    });
    s = s.replace(/(^|[\s(+=\-])([EЕ])(\d+)(?![0-9])/g, (m, pre, letter, digits) => {
      return pre + letter + toUnicodeSubDigits(digits);
    });
    s = s.replace(/(^|[\s(+=\-])(q)(\d+)(?![0-9])/gi, (m, pre, letter, digits) => {
      return pre + letter + toUnicodeSubDigits(digits);
    });
    return s;
  }

  function formatPhysicsPlainToHtml(text) {
    if (text == null) return "";
    return formatChemistryPlainToHtml(applyPhysicsPlainTransforms(String(text)));
  }

  function setPhysicsPlainOrRich(el, plain) {
    el.classList.add("chem-formula-text");
    el.innerHTML = formatPhysicsPlainToHtml(plain || "");
  }

  function formatMathPlainToHtml(text) {
    if (text == null) return "";
    let s = escapeHtmlText(String(text));
    // Дроби з дужками: a/(...) або (...)/b
    s = s.replace(
      /(^|[\s=+\-])([A-Za-zА-Яа-яxх0-9.,⁰¹²³⁴⁵⁶⁷⁸⁹²³⁴⁵⁶⁷⁸⁹]+)\s*\/\s*\(([^()]+)\)(?=$|[\s)\],;:+\-*=])/g,
      '$1<span class="math-frac"><span class="math-frac__top">$2</span><span class="math-frac__bar"></span><span class="math-frac__bottom">($3)</span></span>'
    );
    s = s.replace(
      /(^|[\s=+\-])\(([^()]+)\)\s*\/\s*([A-Za-zА-Яа-яxх0-9.,⁰¹²³⁴⁵⁶⁷⁸⁹²³⁴⁵⁶⁷⁸⁹]+)(?=$|[\s)\],;:+\-*=])/g,
      '$1<span class="math-frac"><span class="math-frac__top">($2)</span><span class="math-frac__bar"></span><span class="math-frac__bottom">$3</span></span>'
    );
    // Прості дроби: a/b
    s = s.replace(
      /(^|[\s(=+\-])([A-Za-zА-Яа-яxх0-9.,⁰¹²³⁴⁵⁶⁷⁸⁹²³⁴⁵⁶⁷⁸⁹]+)\s*\/\s*([A-Za-zА-Яа-яxх0-9.,⁰¹²³⁴⁵⁶⁷⁸⁹²³⁴⁵⁶⁷⁸⁹]+)(?=$|[\s)\],;:+\-*=])/g,
      '$1<span class="math-frac"><span class="math-frac__top">$2</span><span class="math-frac__bar"></span><span class="math-frac__bottom">$3</span></span>'
    );
    // Корінь з дужками: √( ... )
    s = s.replace(
      /√\s*\(([^()]+)\)/g,
      '<span class="math-root"><span class="math-root__sign">√</span><span class="math-root__arg">($1)</span></span>'
    );
    // Корінь без дужок: √x
    s = s.replace(
      /√\s*([A-Za-zА-Яа-яxх0-9]+)/g,
      '<span class="math-root"><span class="math-root__sign">√</span><span class="math-root__arg">$1</span></span>'
    );
    return s.replace(/\n/g, "<br>\n");
  }

  function setMathPlainOrRich(el, plain) {
    el.classList.add("math-rich-text");
    el.innerHTML = formatMathPlainToHtml(plain || "");
  }

  function isUkrLiteratureSubject(question) {
    return question && question.subject === "Українська література";
  }

  /** Виділення фрагментів у «лапках» для умов укр. літ. (як у бланку НМТ). */
  function ukrLiteraturePlainStemToHtml(plain) {
    if (plain == null || String(plain).trim() === "") return "";
    let s = escapeHtmlText(String(plain));
    s = s.replace(/\n/g, "<br/>");
    s = s.replace(/«([^»]+)»/g, "«<strong>$1</strong>»");
    return s;
  }

  function escapeHtmlText(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /** Підрядники / надрядники в «плоских» хімічних формулах (Na2SO4, (NO3)2, 2SO2 тощо). */
  function formatChemistryFormulaSegment(s) {
    if (!s) return "";
    let i = 0;
    let out = "";
    while (i < s.length) {
      if (s[i] === "(") {
        let depth = 1;
        let j = i + 1;
        while (j < s.length && depth > 0) {
          if (s[j] === "(") depth++;
          else if (s[j] === ")") depth--;
          j++;
        }
        if (depth !== 0) {
          out += escapeHtmlText(s[i++]);
          continue;
        }
        const inner = s.slice(i + 1, j - 1);
        const tail = s.slice(j);
        const subM = /^(\d+)/.exec(tail);
        const subLen = subM ? subM[0].length : 0;
        const innerTrim = inner.trim();
        const romanOnly = /^[IVXLCDM]+$/i.test(innerTrim);
        out +=
          "(" +
          (romanOnly ? escapeHtmlText(inner) : formatChemistryFormulaSegment(inner)) +
          ")" +
          (subLen ? "<sub>" + escapeHtmlText(subM[1]) + "</sub>" : "");
        i = j + subLen;
        continue;
      }
      if (s[i] === "^") {
        i++;
        let sup = "";
        while (i < s.length && /[\d+\-±]/.test(s[i])) sup += s[i++];
        if (sup) out += "<sup>" + escapeHtmlText(sup) + "</sup>";
        continue;
      }
      if (/\d/.test(s[i])) {
        const atStart = i === 0;
        const prev = i > 0 ? s[i - 1] : "";
        const afterOp = /[+\s⇄→=*,]/.test(prev);
        if (atStart || afterOp) {
          const startI = i;
          let d = "";
          while (i < s.length && /\d/.test(s[i])) d += s[i++];
          if (i < s.length && (s[i] === "," || s[i] === ".")) {
            i = startI;
          } else if (i < s.length && /[A-Z]/.test(s[i])) {
            out += escapeHtmlText(d);
            continue;
          } else {
            i = startI;
          }
        }
      }
      if (/[A-Z]/.test(s[i])) {
        let el = s[i++];
        if (i < s.length && /[a-z]/.test(s[i])) el += s[i++];
        let sub = "";
        while (i < s.length && /\d/.test(s[i])) sub += s[i++];
        out += escapeHtmlText(el) + (sub ? "<sub>" + escapeHtmlText(sub) + "</sub>" : "");
        continue;
      }
      out += escapeHtmlText(s[i++]);
    }
    return out;
  }

  function formatChemistryPlainToHtml(text) {
    if (text == null) return "";
    return String(text)
      .split("\n")
      .map((line) => formatChemistryFormulaSegment(line))
      .join("<br>\n");
  }

  function setRichText(el, content, asHtml) {
    if (asHtml) el.innerHTML = content || "";
    else el.textContent = content || "";
  }

  function setChemistryPlainOrRich(el, plain) {
    el.classList.add("chem-formula-text");
    el.innerHTML = formatChemistryPlainToHtml(plain || "");
  }

  const UA_OPTION_MARKS = ["А", "Б", "В", "Г", "Д", "Е", "Є", "Ж", "З"];
  const EN_OPTION_MARKS = ["A", "B", "C", "D", "E", "F", "G", "H"];

  /**
   * Підпис варіанта в інтерфейсі — українські літери А, Б, В, Г …
   * Значення value у полів лишаються ключами з банку (часто A–D), перевірка відповідей не змінюється.
   */
  function ukrOptionMark(question, index, fallbackLatin) {
    if (isEnglishSubject(question)) {
      const fb = String(fallbackLatin || "").trim();
      if (fb) return fb.toUpperCase();
      if (index >= 0 && index < EN_OPTION_MARKS.length) return EN_OPTION_MARKS[index];
      return "";
    }
    if (index >= 0 && index < UA_OPTION_MARKS.length) {
      return UA_OPTION_MARKS[index];
    }
    return fallbackLatin || "";
  }

  function mergeAnswers(serverAnswers, local) {
    const a = typeof serverAnswers === "object" && serverAnswers !== null ? { ...serverAnswers } : {};
    const b = typeof local === "object" && local !== null ? { ...local } : {};
    const merged = { ...a, ...b };
    const out = {};
    Object.keys(merged).forEach((k) => {
      out[k] = parseStoredValue(merged[k]);
    });
    return out;
  }

  function loadLocalAnswers() {
    const key = sessionId ? `answers_${sessionId}` : null;
    if (!key) return {};
    try {
      return JSON.parse(localStorage.getItem(key) || "{}") || {};
    } catch {
      return {};
    }
  }

  function persistLocalAnswers() {
    const key = sessionId ? `answers_${sessionId}` : null;
    if (!key) return;
    localStorage.setItem(key, JSON.stringify(savedAnswers));
  }

  function parseStoredValue(raw) {
    if (raw === null || raw === undefined) return raw;
    if (typeof raw === "object") return raw;
    const s = String(raw);
    if (
      (s.startsWith("{") && s.endsWith("}")) ||
      (s.startsWith("[") && s.endsWith("]"))
    ) {
      try {
        return JSON.parse(s);
      } catch {
        return raw;
      }
    }
    return raw;
  }

  /* ---------- draft answers + explicit save ---------- */

  let answerDisplay = {};

  function cloneAnswer(v) {
    if (v === null || v === undefined) return v;
    if (typeof v === "object") {
      try {
        return JSON.parse(JSON.stringify(v));
      } catch {
        return Array.isArray(v) ? [...v] : { ...v };
      }
    }
    return v;
  }

  function findQuestionById(qid) {
    return (allQuestions || []).find((q) => q && String(q.id) === String(qid));
  }

  function englishResolveRootQuestionId(preferredIds, fallbackId) {
    const candidates = Array.isArray(preferredIds) ? preferredIds : [];
    for (const id of candidates) {
      if (id && findQuestionById(id)) return String(id);
    }
    return String(fallbackId || "");
  }

  function englishNestedRoot(question) {
    if (!question || !isEnglishSubject(question)) return null;
    const qn = Number(question.questionNumber);
    const tk = Number(question.task);
    if (tk === 1 && qn >= 1 && qn <= 5) {
      return {
        rootId: englishResolveRootQuestionId(["english_v2_1", "english_1"], "english_v2_1"),
        slot: String(qn),
      };
    }
    if (tk === 3 && qn >= 11 && qn <= 16) {
      return {
        rootId: englishResolveRootQuestionId(["english_v2_11", "english_11"], "english_v2_11"),
        slot: String(qn),
      };
    }
    return null;
  }

  /**
   * Скоуп збереження / scroll для картки питання (без вкладених english-груп).
   * Раніше викликалось englishNavTargetQuestionId — функція була відсутня → ReferenceError при збереженні.
   */
  function englishNavTargetQuestionId(question) {
    if (!question) return "";
    return String(question.id);
  }

  function navQuestionsForCurrentSubject() {
    return visibleQuestions;
  }

  /**
   * Демо-бланк НМТ (англійська): стабільний індекс Task 1…6 лише для UI-групування.
   * Не змінює дані на сервері; узгоджує відображення, якщо taskGroup у Mongo/JSON різний (english_task_* vs task_*).
   */
  function englishTaskIndexFromQuestionNumber(qn) {
    const n = Number(qn);
    if (!Number.isFinite(n)) return null;
    if (n >= 1 && n <= 5) return 1;
    if (n >= 6 && n <= 10) return 2;
    if (n >= 11 && n <= 16) return 3;
    if (n >= 17 && n <= 22) return 4;
    if (n >= 23 && n <= 27) return 5;
    if (n >= 28 && n <= 32) return 6;
    return null;
  }

  function englishStableTaskGroupKey(q) {
    if (!q || !isEnglishSubject(q)) return "";
    const idx = englishTaskIndexFromQuestionNumber(q.questionNumber);
    return idx != null ? `english_ui_task_${idx}` : String(q.taskGroup || q.groupKey || "");
  }

  function englishGroupKeyForSharedImage(q) {
    if (!q) return "";
    if (isEnglishSubject(q)) {
      const stable = englishStableTaskGroupKey(q);
      return stable || String(q.taskGroup || q.groupKey || "");
    }
    return String(q.taskGroup || q.groupKey || "");
  }

  function englishShouldUseDropdown(question) {
    return Boolean(question && isEnglishSubject(question));
  }

  function englishIsRenderableQuestion(question) {
    if (!question || !isEnglishSubject(question)) return false;
    if (question.id == null || String(question.id).trim() === "") return false;
    const qn = Number(question.questionNumber);
    if (!Number.isFinite(qn) || qn < 1 || qn > 32) return false;
    const hasQuestionText = String(question.question || "").trim() !== "";
    const hasInstruction = String(question.instructionHtml || "").trim() !== "";
    const hasBodyText = String(question.textBody || "").trim() !== "";
    const hasImage = Boolean(question.image);
    const hasOptions = Array.isArray(question.options) && question.options.length > 0;
    const hasLeft = Array.isArray(question.left) && question.left.length > 0;
    const hasRight = Array.isArray(question.right) && question.right.length > 0;
    const hasChoices = Array.isArray(question.choices) && question.choices.length > 0;
    return (
      hasQuestionText ||
      hasInstruction ||
      hasBodyText ||
      hasImage ||
      hasOptions ||
      hasLeft ||
      hasRight ||
      hasChoices
    );
  }

  function getRenderableEnglishQuestions(list) {
    return (Array.isArray(list) ? list : [])
      .filter((q) => englishIsRenderableQuestion(q))
      .sort((a, b) => Number(a.questionNumber) - Number(b.questionNumber));
  }

  function englishAnswerKeysForQuestion(question) {
    const opts = Array.isArray(question && question.options) ? question.options : [];
    if (opts.length === 0) return [];
    return opts
      .map((opt, i) => {
        if (opt && typeof opt === "object" && opt.key != null && String(opt.key).trim() !== "") {
          return String(opt.key).trim();
        }
        return String.fromCharCode(65 + i);
      })
      .filter((k) => k !== "");
  }

  function englishDisplayAnswerForQuestion(question, displayMap) {
    const direct = displayMap[question.id];
    if (direct !== undefined && direct !== null && typeof direct !== "object") {
      return String(direct);
    }
    const nest = englishNestedRoot(question);
    if (!nest) return "";
    const root = displayMap[nest.rootId];
    if (root && typeof root === "object" && !Array.isArray(root) && root[nest.slot] != null) {
      return String(root[nest.slot]);
    }
    return "";
  }

  function buildEnglishSelect(question, displayMap) {
    const qNum = Number(question.questionNumber);
    const number = Number.isFinite(qNum) ? qNum : "";
    const select = document.createElement("select");
    select.className = "english-answer-select cloze-select";
    if (number) select.setAttribute("aria-label", `Відповідь для питання ${number}`);

    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "-- Оберіть --";
    select.appendChild(empty);

    const opts = Array.isArray(question && question.options) ? question.options : [];
    const keys = Array.isArray(question && question.optionKeys) ? question.optionKeys : [];
    let pairs = englishAnswerKeysForQuestion(question).map((key, i) => ({
      key,
      text: String(opts[i] || "").trim(),
      fallbackKey: String(keys[i] || "").trim(),
    }));
    if (pairs.length === 0 && Array.isArray(question && question.right) && question.right.length > 0) {
      const rightKeys = Array.isArray(question && question.rightKeys) ? question.rightKeys : [];
      pairs = question.right.map((text, i) => ({
        key:
          rightKeys[i] != null && String(rightKeys[i]).trim() !== ""
            ? String(rightKeys[i]).trim()
            : String.fromCharCode(65 + i),
        text: String(text || "").trim(),
        fallbackKey: "",
      }));
    }
    pairs.forEach(({ key, text, fallbackKey }, pi) => {
      const opt = document.createElement("option");
      opt.value = key || fallbackKey;
      const mark = ukrOptionMark(question, pi, key || fallbackKey);
      opt.textContent = text ? `${mark}. ${text}` : String(mark);
      select.appendChild(opt);
    });

    const saved = englishDisplayAnswerForQuestion(question, displayMap);
    if (saved) select.value = saved;
    select.dataset.questionId = String(question.id);
    select.addEventListener("change", () => handleDraftChange(question.id, select.value));
    return select;
  }

  function buildEnglishGroupedSaveBar(taskBlock, taskItems, navItems) {
    if (!taskBlock || !Array.isArray(taskItems) || taskItems.length === 0) return;
    taskBlock.classList.add("english-grouped-question");
    const idsSource = Array.isArray(navItems) && navItems.length > 0 ? navItems : taskItems;
    taskBlock.dataset.questionIds = idsSource.map((q) => String(q.id)).join(",");
    taskBlock.dataset.saveQuestionIds = taskItems.map((q) => String(q.id)).join(",");

    const bar = document.createElement("div");
    bar.className = "q-save-bar";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-save-answer";
    btn.textContent = "Зберегти відповідь";
    const status = document.createElement("span");
    status.className = "q-save-status";
    btn.addEventListener("click", () => handleSaveAnswerClick(taskItems[0].id, btn, status, taskBlock));
    bar.appendChild(btn);
    bar.appendChild(status);
    taskBlock.appendChild(bar);
  }

  function englishTaskOptionLabels(taskItems) {
    const withOptionKeys = (Array.isArray(taskItems) ? taskItems : []).find(
      (q) =>
        Array.isArray(q && q.optionKeys) &&
        q.optionKeys.length > 0 &&
        Array.isArray(q && q.options) &&
        q.options.length > 0
    );
    if (withOptionKeys) {
      return withOptionKeys.optionKeys.map((k, i) => ({
        key: String(k || "").trim(),
        text: String(withOptionKeys.options[i] || "").trim(),
      }));
    }
    const withRightKeys = (Array.isArray(taskItems) ? taskItems : []).find(
      (q) =>
        Array.isArray(q && q.rightKeys) &&
        q.rightKeys.length > 0 &&
        Array.isArray(q && q.right) &&
        q.right.length > 0
    );
    if (withRightKeys) {
      return withRightKeys.rightKeys.map((k, i) => ({
        key: String(k || "").trim(),
        text: String(withRightKeys.right[i] || "").trim(),
      }));
    }
    return [];
  }

  function stripHtmlTags(text) {
    const s = String(text || "");
    const tmp = document.createElement("div");
    tmp.innerHTML = s;
    return String(tmp.textContent || tmp.innerText || "").trim();
  }

  function extractEnglishTask3Prompt(taskItems) {
    const source = (Array.isArray(taskItems) ? taskItems : []).find(
      (q) => typeof q.question === "string" && q.question.trim() !== ""
    );
    const raw = source ? String(source.question || "") : "";
    const plain = stripHtmlTags(raw).replace(/\s+/g, " ").trim();
    const whichLib = plain.match(/Which library[^?]*\?/i);
    if (whichLib && whichLib[0]) return whichLib[0].trim();
    const restaurant = plain.match(/This restaurant\b[^.]*\.?/i);
    if (restaurant && restaurant[0]) return restaurant[0].trim();
    if (plain) return plain;
    return "Which library __________?";
  }

  function normalizeInlineText(text) {
    return stripHtmlTags(text)
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  /** Підпис рядка зліва для matching (п. 11), якщо умова вже показана зверху й текст рядка прибрано як дубль. */
  function englishTask3LeftItemCaption(q) {
    const qn = Number(q && q.questionNumber);
    if (!Number.isFinite(qn) || qn !== 11) return "";
    if (!q || canonicalType(q.type) !== "match") return "";
    const left = Array.isArray(q.left) ? q.left : [];
    if (left.length === 0) return "";
    const keys = Array.isArray(q.leftKeys) ? q.leftKeys : [];
    const idx = keys.findIndex((k) => String(k).trim() === "11");
    const i = idx >= 0 ? idx : 0;
    const t = String(left[i] != null ? left[i] : "").trim();
    /** normalizeQuestion підставляє key у left, коли text порожній — не дублювати номер питання в тексті рядка */
    if (t !== "" && /^\d+$/.test(t) && Number(t) === qn) return "";
    return t;
  }

  /**
   * Прибирає дубль підзаголовка Task 3 (варіант 1: Which library … ?; варіант 2: This restaurant … .)
   * під спільною фразою; довший стем лишає без останнього речення з цією фразою.
   */
  function englishTask3RowDisplayQuestion(q, task3Prompt) {
    const raw = String(q.question || "").trim();
    const plain = stripHtmlTags(raw).replace(/\s+/g, " ").trim();
    if (!plain) return "";
    const pPlain = stripHtmlTags(String(task3Prompt || "")).replace(/\s+/g, " ").trim();
    if (pPlain && normalizeInlineText(plain) === normalizeInlineText(pPlain)) return "";
    let cut = plain.replace(/\s*Which library[^?]*\?\s*$/i, "").trim().replace(/[.\u2013\u2014\s]+$/g, "").trim();
    if (cut !== plain) return cut;
    cut = plain.replace(/\s*This restaurant\b[^.]*\.?\s*$/i, "").trim().replace(/[.\u2013\u2014\s]+$/g, "").trim();
    if (cut !== plain) return cut;
    return raw;
  }

  function renderEnglishTask1(taskNo, taskItems, displayMap) {
    const taskBlock = document.createElement("div");
    taskBlock.className = "task-block task-block--english";

    const head = document.createElement("h3");
    head.className = "task-title";
    head.textContent = `Task ${taskNo}`;
    taskBlock.appendChild(head);

    const instructionSource = taskItems.find(
      (q) => typeof q.instructionHtml === "string" && q.instructionHtml.trim() !== ""
    );
    if (instructionSource) {
      const ins = document.createElement("div");
      ins.className = "task-instruction q-instruction";
      ins.innerHTML = instructionSource.instructionHtml;
      taskBlock.appendChild(ins);
    }

    const imageSource =
      taskItems.find((q) => Array.isArray(q.images) && q.images.length > 0) || taskItems.find((q) => q.image);
    if (imageSource && Array.isArray(imageSource.images) && imageSource.images.length > 0) {
      imageSource.images.forEach((src) => {
        if (!src || String(src).trim() === "") return;
        const img = document.createElement("img");
        img.src = String(src).trim();
        img.alt = "";
        img.className = "question-stem-image";
        img.loading = "lazy";
        taskBlock.appendChild(img);
      });
    } else if (imageSource && imageSource.image) {
      const raw = String(imageSource.image).trim();
      /* Будь-який шлях з банку / API (en2_1.png, english_2_1.png тощо), не лише task1_v2 */
      const imageSrc = raw !== "" ? raw : "/images/english/task1.png";
      if (imageSrc) {
        const img = document.createElement("img");
        img.src = imageSrc;
        img.alt = "";
        img.className = "question-stem-image";
        img.loading = "lazy";
        taskBlock.appendChild(img);
      }
    }

    const labels = englishTaskOptionLabels(taskItems);
    const rootQuestion =
      taskItems.find((q) => Number(q && q.questionNumber) === 1) ||
      taskItems.find((q) => String(q && q.id).trim() === "english_1") ||
      taskItems.find((q) => String(q && q.id).trim() === "english_v2_1") ||
      taskItems[0] ||
      null;
    const rowKeys = ["1", "2", "3", "4", "5"];
    const fakeMatchQuestion = {
      id: rootQuestion ? rootQuestion.id : "english_1",
      subject: rootQuestion ? rootQuestion.subject : "Англійська мова",
      type: "match",
      matchLayout: "drag",
      left: rowKeys.map(() => ""),
      leftKeys: rowKeys,
      right: labels.map((item) => String(item.text || "")),
      rightKeys: labels.map((item) => String(item.key || "")),
    };
    const savedRaw =
      rootQuestion && displayMap && displayMap[rootQuestion.id] && typeof displayMap[rootQuestion.id] === "object"
        ? displayMap[rootQuestion.id]
        : {};
    const matchWrap = document.createElement("div");
    renderMatchingDragQuestion(matchWrap, fakeMatchQuestion, savedRaw, (_questionId, next) => {
      if (!rootQuestion) return;
      draftAnswers[rootQuestion.id] = cloneAnswer(next);
      applyGlobals();
    });
    taskBlock.appendChild(matchWrap);

    if (rootQuestion) {
      buildEnglishGroupedSaveBar(taskBlock, [rootQuestion], taskItems);
    }
    return taskBlock;
  }

  function renderEnglishTask2or3(taskNo, taskItems, displayMap) {
    const taskBlock = document.createElement("div");
    taskBlock.className = "task-block task-block--english";

    const head = document.createElement("h3");
    head.className = "task-title";
    head.textContent = `Task ${taskNo}`;
    taskBlock.appendChild(head);

    const instructionSource = taskItems.find(
      (q) => typeof q.instructionHtml === "string" && q.instructionHtml.trim() !== ""
    );
    if (instructionSource) {
      const ins = document.createElement("div");
      ins.className = "task-instruction q-instruction";
      ins.innerHTML = instructionSource.instructionHtml;
      taskBlock.appendChild(ins);
    }

    const imageSource = taskItems.find((q) => q.image);
    const imageSrc = (() => {
      if (Number(taskNo) === 3) {
        return (imageSource && String(imageSource.image || "").trim()) || "/images/english/task3.jpg";
      }
      if (Number(taskNo) === 2) {
        const fromData = imageSource && imageSource.image ? String(imageSource.image || "").trim() : "";
        if (!fromData || fromData.includes("/images/english/task2_v2.png")) {
          return "/images/question_bank/en2_4.png";
        }
        return fromData;
      }
      return imageSource && imageSource.image ? imageSource.image : "";
    })();
    if (imageSrc) {
      const img = document.createElement("img");
      img.src = imageSrc;
      img.alt = "";
      img.className = "question-stem-image";
      img.loading = "lazy";
      taskBlock.appendChild(img);
    }

    const task3Prompt = Number(taskNo) === 3 ? extractEnglishTask3Prompt(taskItems) : "";
    if (Number(taskNo) === 3) {
      const prompt = document.createElement("div");
      prompt.className = "question-text question-text-body";
      const strong = document.createElement("strong");
      strong.textContent = task3Prompt;
      prompt.appendChild(strong);
      taskBlock.appendChild(prompt);
    }

    const isTask2or3 = Number(taskNo) === 2 || Number(taskNo) === 3;
    taskItems.forEach((q) => {
      let rowDisplay = String(q.question || "").trim();
      if (Number(taskNo) === 3) {
        rowDisplay = englishTask3RowDisplayQuestion(q, task3Prompt);
        if (!stripHtmlTags(rowDisplay).trim() && Number(q.questionNumber) === 11) {
          const cap = englishTask3LeftItemCaption(q);
          if (cap) rowDisplay = cap;
        }
      }

      const row = document.createElement("div");
      row.className = `task-question-row${isTask2or3 ? " task-question-row--stacked" : ""}`;
      const qNum = Number(q.questionNumber);
      const number = Number.isFinite(qNum) ? qNum : "";

      const numberEl = document.createElement("span");
      numberEl.className = `question-number${isTask2or3 ? " question-number--strong" : ""}`;
      numberEl.textContent = number ? `${number}.` : "";
      row.appendChild(numberEl);

      const textEl = document.createElement("span");
      textEl.className = "question-text question-text-body";
      const hasHtmlTags = /<[^>]+>/.test(rowDisplay);
      setRichText(textEl, rowDisplay, hasHtmlTags || isHtmlQuestion(q));
      row.appendChild(textEl);

      const selectWrap = document.createElement("div");
      selectWrap.className = "english-dropdown-row";
      selectWrap.appendChild(buildEnglishSelect(q, displayMap));
      row.appendChild(selectWrap);
      taskBlock.appendChild(row);
    });

    buildEnglishGroupedSaveBar(taskBlock, taskItems);
    return taskBlock;
  }

  function englishClozeMergedDraftBag(rootId, gaps) {
    const d = draftAnswers[rootId];
    const s = savedAnswers[rootId];
    const base =
      typeof d === "object" && d !== null && !Array.isArray(d)
        ? { ...d }
        : typeof s === "object" && s !== null && !Array.isArray(s)
          ? { ...s }
          : {};
    (Array.isArray(gaps) ? gaps : []).forEach((g) => {
      const k = String(g);
      if (base[k] == null) base[k] = "";
    });
    return base;
  }

  /** Якщо з API не прийшов textBody / варіанти (часто при окремих картках 17–22). */
  const ENGLISH_TASK4_FALLBACK_TEXT =
    "Rocking the Cosmos\n\n" +
    "Dr. Brian May is an astrophysicist; (17) ____________ and\n" +
    "eventually earned his doctorate there. He went on to write a\n" +
    "book about the history of the universe and become chancellor\n" +
    "of John Moore's University in Liverpool.\n\n" +
    "That's a quick view of Dr. May's resume. But it does leave\n" +
    "one thing out. Although he began studying for his degree in the\n" +
    "early 1970s, (18) ____________. Something came up, you\n" +
    "might say, and sidetracked him for thirty-five years.\n\n" +
    "The man who loved studying stars became a star himself.\n" +
    "When he wasn't studying astrophysics, Brian played the guitar.\n" +
    "And his band was getting so busy that (19) ____________.\n\n" +
    "The band was called Smile, until (20) _____________ Queen.\n" +
    "Bulsara changed his name to Freddie Mercury, Brian May left\n" +
    "his studies behind to go on tour, and (21) ____________. May\n" +
    "says his physics training helped him with his music career.\n" +
    "It came in handy, for instance, when (22) _____________.\n\n" +
    "In an age before digital, he was able to make the calculations\n" +
    "necessary to create the sound of thousands of people stomping\n" +
    "and clapping with no echo whatsoever.\n\n" +
    "As a result, Brian May can claim the distinction of being the\n" +
    "only astrophysicist in the world ever inducted into the Rock\n" +
    "and Roll Hall of Fame.";

  /** Task 4, варіант 2: один блок тексту + (17)–(22) як у бланку (текст на клієнті, без зміни JSON). */
  const ENGLISH_TASK4_PECHA_TEXT =
    "What is a Pecha Kucha Presentation?\n\n" +
    "Imagine this: You're in a presentation, (17) ________ reading directly from a PowerPoint. Their voice is monotonous, and without realising it, you start disconnecting from what they are saying within a few minutes. Sounds familiar? The good news: there is a solution. If you want your presentations to tell a story, and keep the audience engaged, there is a presentation style you should know about: Pecha Kucha.\n\n" +
    "Pecha Kucha, chit-chat in Japanese, is a unique presentation style. These presentations are known for (18) ________ rather than text and are typically brief. They use the 20x20 rule, where each presentation consists of 20 slides, and each slide is displayed for only 20 seconds, automatically progressing to the next one. This results in a total presentation time of 6 minutes and 40 seconds.\n\n" +
    "This might be a new format that challenges the speaker more than regular presentations, but it undoubtedly has its benefits. The main one is the huge improvement in the audience's experience. Why? It keeps presentations concise and dynamic, (19) ________. It minimises distractions and maximises engagement. It helps speakers stay on-topic, preventing them from going off track and (20) ________.\n\n" +
    "Pecha Kucha presentations were created in Tokyo in 2003 by architects Astrid Klein and Mark Dytham. Since then, its popularity has gone beyond the design field, (21) ________. These presentations are now used in many different settings (22) ________ and even informal gatherings.";

  const ENGLISH_TASK4_FALLBACK_CHOICES = [
    { key: "A", text: "he had to make a choice between school and his music" },
    { key: "B", text: "Farrokh Bulsara was a singer, songwriter, and lead vocalist" },
    { key: "C", text: 'he was designing the "stomp, stomp, clap" section of "We Will Rock You"' },
    { key: "D", text: "Queen went on to become one of the biggest music acts of all time" },
    { key: "E", text: "he didn't manage to earn it until 2007" },
    { key: "F", text: "Queen were one of the biggest stadium rock bands in the world" },
    { key: "G", text: "he studied math and physics at Imperial College in London" },
    { key: "H", text: "lead singer Farrokh Bulsara suggested a different name" },
  ];

  const ENGLISH_TASK5_FALLBACK_TEXT =
    "The History of the T-Shirt\n\n" +
    "At the beginning of the twentieth century, the T-Shirt quickly became an American favourite. Now, a century later, the T-Shirt (23) __________ as popular as ever.\n" +
    "The American T-Shirt began (24) __________ WWI when American armed forces noticed European soldiers wearing a lightweight cotton undershirt on the hot European summer days. Compared to the wool uniforms that the American soldiers wore, these undershirts were cooler and more comfortable and they quickly caught on with the Americans. Due to their simple (25) __________, these shirts became known in the USA as \"T-Shirts\".\n" +
    "In the 60s people began to tie-dye and screen-print the basic cotton T-Shirt making it an even bigger commercial (26) __________. Advances in printing and dying allowed more variety and the Tank Top, Muscle Shirt, Scoop Neck, V-Neck, and many other variations of the T-Shirt (27) __________ into fashion.";

  /** Task 5, варіант 2: один блок + (23)–(27); варіанти з існуючих question.options у сесії. */
  const ENGLISH_TASK5_V2_INLINE_TEXT =
    "Could Early Music Training Help Babies Learn Language?\n\n" +
    "I started playing the piano when I was nine years old, and learning English when I was 12. Later, it (23) ________ me how similar language and music are to each other. Language and music both require rhythm; otherwise they don't (24) ________ any sense. They're also both built from smaller units \u2013 syllables and musical beats. And the process of (25) ________ them is remarkably similar, including precise movements, repetitive practice and focused (26) ________.\n\n" +
    "All of this made me (27) ________ if music shapes how the brain perceives sounds other than musical notes. And if so, could learning music help us learn languages?";

  /** Task 6, варіант 2: один блок + (28)–(32); варіанти з існуючих question.options у сесії. */
  const ENGLISH_TASK6_V2_INLINE_TEXT =
    "Raccoon Scales Building\n\n" +
    "A woman (28) ________ on the 10th floor of an apartment building was shocked to discover a raccoon asleep on her balcony. She called experts from Skedaddle Humane Wildlife Control to come remove the animal and return it to the wild. The raccoon had (29) ________ plans, though. When the team from Skedaddle (30) ________, the raccoon darted to the corner of the balcony, hoisted itself over the railing, and slowly inched backward down the building. After taking a break on a fourth-floor balcony, the raccoon resumed its trip to the ground, and ran away from the apartment building.\n\n" +
    "Larry Sorel, director of the Seneca Park Zoo in Rochester, New York, says balconies can be inviting places for raccoons to shelter, especially if food (31) ________ out. \"Raccoons are great climbers \u2014 they can get almost (32) ________ with their human-like hands,\" Sorel says. \"But I'm surprised this raccoon climbed quite so high!\"";

  const ENGLISH_TASK6_FALLBACK_TEXT =
    "Why Does Red Mean Stop?\n\n" +
    "The 19th-century Scottish engineer Robert Stevenson, who was active in designing early lighthouses, (28) __________ for an alternative colour to white - most lighthouses had a white beacon - when he built a lighthouse near to one that already existed, because he was afraid ships wouldn't be able to tell which was which.\n" +
    "Of the light sources and (29) __________ glasses available at the time, he found that red was a particularly intense light, meaning it could (30) __________ from the greatest distance.\n" +
    "So, in maritime signalling red became an alternative to white, and was later adopted by the Admiralty in 1852 (31) __________ the port-side on steam vessels. Green was adopted for the starboard-side, and vessels seeing the green light on (32) __________ ships had the right of way.\n" +
    "When train tracks were developed, engineers adopted this system as meaning stop and go - and the same system continued to be used with cars.";

  function englishTask4ChoiceEntries(taskItems) {
    const withLabels = taskItems.find((q) => Array.isArray(q.choiceLabels) && q.choiceLabels.length > 0);
    if (withLabels) return withLabels.choiceLabels;
    const withStrChoices = taskItems.find(
      (q) => Array.isArray(q.choices) && q.choices.length > 0 && typeof q.choices[0] === "string"
    );
    if (withStrChoices) {
      return withStrChoices.choices.map((k) => ({ key: String(k).trim(), text: String(k) }));
    }
    const withOptions = taskItems.find((q) => Array.isArray(q.options) && q.options.length >= 4);
    if (!withOptions) return [];
    const opts = withOptions.options;
    const keys = Array.isArray(withOptions.optionKeys) ? withOptions.optionKeys : [];
    return opts.map((o, i) => {
      if (o && typeof o === "object" && o.key != null) {
        return { key: String(o.key).trim(), text: typeof o.text === "string" ? o.text : "" };
      }
      const key =
        keys[i] != null && String(keys[i]).trim() !== ""
          ? String(keys[i]).trim()
          : String.fromCharCode(65 + i);
      const text = typeof o === "string" ? o : String(o || "");
      return { key, text };
    });
  }

  /** true — окремі картки 17–22 (рядкова відповідь на кожну); false — одна cloze-картка (об'єкт {17:…}). */
  function englishTask4UsePerGapQuestionIds(taskItems) {
    const inRange = (Array.isArray(taskItems) ? taskItems : []).filter((q) => {
      const n = Number(q && q.questionNumber);
      return Number.isFinite(n) && n >= 17 && n <= 22;
    });
    if (inRange.length === 0) return false;
    const allNonCloze = inRange.every((q) => canonicalType(q.type) !== "cloze_matching");
    if (allNonCloze) return true;
    return inRange.length >= 2;
  }

  function resolveEnglishTask4InlineModel(taskItems) {
    const fromApi = taskItems.find((q) => String(q.textBody || "").trim() !== "");
    const isEnglishV2 = (Array.isArray(taskItems) ? taskItems : []).some(
      (q) => Number(q.variant) === 2 || /^english_v2_/i.test(String(q && q.id))
    );
    const textBody = isEnglishV2
      ? ENGLISH_TASK4_PECHA_TEXT.trim()
      : fromApi
        ? String(fromApi.textBody).trim()
        : ENGLISH_TASK4_FALLBACK_TEXT.trim();
    let choiceEntries = englishTask4ChoiceEntries(taskItems);
    if (choiceEntries.length === 0) {
      choiceEntries = ENGLISH_TASK4_FALLBACK_CHOICES.slice();
    }
    if (!textBody || choiceEntries.length === 0) return null;
    return { textBody, choiceEntries };
  }

  function englishInlineChoicesByQuestion(taskItems, fromNum, toNum) {
    const out = {};
    (Array.isArray(taskItems) ? taskItems : []).forEach((q) => {
      const n = Number(q && q.questionNumber);
      if (!Number.isFinite(n) || n < fromNum || n > toNum) return;
      const opts = Array.isArray(q.options) ? q.options : [];
      const keys = Array.isArray(q.optionKeys) ? q.optionKeys : [];
      const entries = opts
        .map((o, i) => {
          if (o && typeof o === "object") {
            const key = o.key != null ? String(o.key).trim() : "";
            const text = o.text != null ? String(o.text) : key;
            return key ? { key, text } : null;
          }
          const key =
            keys[i] != null && String(keys[i]).trim() !== ""
              ? String(keys[i]).trim()
              : String.fromCharCode(65 + i);
          const text = typeof o === "string" ? o : String(o || "");
          return { key, text };
        })
        .filter(Boolean);
      if (entries.length > 0) out[String(n)] = entries;
    });
    return out;
  }

  function resolveEnglishTask5Or6InlineModel(taskNo, taskItems) {
    const is5 = Number(taskNo) === 5;
    const is6 = Number(taskNo) === 6;
    if (!is5 && !is6) return null;
    const fromNum = is5 ? 23 : 28;
    const toNum = is5 ? 27 : 32;
    const fallbackText = is5 ? ENGLISH_TASK5_FALLBACK_TEXT : ENGLISH_TASK6_FALLBACK_TEXT;

    const isEnglishV2 = (Array.isArray(taskItems) ? taskItems : []).some(
      (q) => Number(q.variant) === 2 || /^english_v2_/i.test(String(q && q.id))
    );

    const withBody = (Array.isArray(taskItems) ? taskItems : []).find(
      (q) => typeof q.textBody === "string" && q.textBody.trim() !== ""
    );
    const textBody =
      is5 && isEnglishV2
        ? ENGLISH_TASK5_V2_INLINE_TEXT.trim()
        : is6 && isEnglishV2
          ? ENGLISH_TASK6_V2_INLINE_TEXT.trim()
          : withBody
            ? String(withBody.textBody).trim()
            : fallbackText;
    const entriesByGap = englishInlineChoicesByQuestion(taskItems, fromNum, toNum);
    if (!textBody || Object.keys(entriesByGap).length === 0) return null;
    return { textBody, entriesByGap, fromNum, toNum };
  }

  function englishTask4EscapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /** Курсив: Smile, Queen, the Rock and Roll Hall of Fame (з переносом між рядками). */
  function englishTask4FormatRichRun(raw) {
    if (!raw) return "";
    let t = englishTask4EscapeHtml(raw);
    /* Нормалізуємо текст: один перенос -> пробіл, абзацний перенос -> <br><br> */
    t = t.replace(/\r\n?/g, "\n");
    t = t.replace(/\n{2,}/g, "<br><br>");
    t = t.replace(/\n/g, " ");
    t = t.replace(/\b(Smile)\b/g, "<em>$1</em>");
    t = t.replace(/\b(Queen)\b/g, "<em>$1</em>");
    t = t.replace(
      /(\bthe\s+Rock(?:<br>\s*|\s+)+and\s+Roll\s+Hall\s+of\s+Fame\.?)/gi,
      "<em>$1</em>"
    );
    return t;
  }

  function englishTask4AppendRichRun(parent, raw) {
    if (!raw) return;
    const span = document.createElement("span");
    span.className = "english-task4-text-run";
    span.innerHTML = englishTask4FormatRichRun(raw);
    parent.appendChild(span);
  }

  function englishTask4SplitCentreTitle(fullText) {
    const t = String(fullText || "").trim();
    if (/^Rocking the Cosmos\b/m.test(t)) {
      const m = t.match(/^Rocking the Cosmos\s*\n+/);
      if (m) {
        return {
          hasTitle: true,
          titleText: "Rocking the Cosmos",
          bodyText: t.slice(m[0].length).trimStart(),
        };
      }
      return {
        hasTitle: true,
        titleText: "Rocking the Cosmos",
        bodyText: t.replace(/^Rocking the Cosmos\s*/i, "").trimStart(),
      };
    }
    if (/^What is a Pecha Kucha Presentation\?/m.test(t)) {
      const m = t.match(/^What is a Pecha Kucha Presentation\?\s*\n+/);
      if (m) {
        return {
          hasTitle: true,
          titleText: "What is a Pecha Kucha Presentation?",
          bodyText: t.slice(m[0].length).trimStart(),
        };
      }
      return {
        hasTitle: true,
        titleText: "What is a Pecha Kucha Presentation?",
        bodyText: t.replace(/^What is a Pecha Kucha Presentation\?\s*/i, "").trimStart(),
      };
    }
    return { hasTitle: false, titleText: "", bodyText: t };
  }

  function englishInlineSplitLeadingTitle(fullText) {
    const t = String(fullText || "").trim();
    if (!t) return { title: "", bodyText: "" };
    const m = t.match(/^([^\n]+)\s*\n+/);
    if (!m) return { title: "", bodyText: t };
    return { title: String(m[1] || "").trim(), bodyText: t.slice(m[0].length).trimStart() };
  }

  /**
   * Task 4: заголовок по центру, текст по ширині, перед select — жирні (17)…(22), курсив у тексті.
   */
  function renderEnglishTask4InlineClozeText(container, model, taskItems, displayMap) {
    const fullText = String(model.textBody || "");
    const entries = model.choiceEntries || [];
    const perGapIds = englishTask4UsePerGapQuestionIds(taskItems);
    const clozeRoot = taskItems.find((q) => canonicalType(q && q.type) === "cloze_matching");
    const objectAnswerRootId =
      !perGapIds && clozeRoot && clozeRoot.id != null ? String(clozeRoot.id) : null;
    const gaps = objectAnswerRootId && Array.isArray(clozeRoot.clozeGaps) ? clozeRoot.clozeGaps : [];
    const gapBagKeys = gaps.length ? gaps : ["17", "18", "19", "20", "21", "22"];

    const { hasTitle, titleText, bodyText } = englishTask4SplitCentreTitle(fullText);

    const article = document.createElement("div");
    article.className = "english-task4-article";

    if (hasTitle && String(titleText || "").trim() !== "") {
      const titleP = document.createElement("p");
      titleP.className = "english-task4-centre-title";
      const st = document.createElement("strong");
      st.textContent = String(titleText).trim();
      titleP.appendChild(st);
      article.appendChild(titleP);
    }

    const bodyEl = document.createElement("div");
    bodyEl.className = "english-task4-justify-body";

    const gapRe = /\(\s*(\d+)\s*\)\s*_{2,}/g;
    let lastIndex = 0;
    let m;
    while ((m = gapRe.exec(bodyText)) !== null) {
      const before = bodyText.slice(lastIndex, m.index);
      englishTask4AppendRichRun(bodyEl, before);

      const gapNum = String(m[1]);
      const gapQ = taskItems.find((q) => Number(q.questionNumber) === Number(gapNum));
      const sel = document.createElement("select");
      sel.className = "english-answer-select cloze-select english-inline-cloze-select";
      sel.dataset.gapKey = gapNum;
      sel.setAttribute("aria-label", `Питання ${gapNum}: оберіть варіант`);

      if (perGapIds && gapQ && gapQ.id != null) {
        sel.dataset.questionId = String(gapQ.id);
      } else if (objectAnswerRootId) {
        sel.dataset.questionId = objectAnswerRootId;
      } else if (gapQ && gapQ.id != null) {
        sel.dataset.questionId = String(gapQ.id);
      }

      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "-- Оберіть --";
      sel.appendChild(empty);

      entries.forEach((entry, ei) => {
        const k = entry.key != null ? String(entry.key).trim() : "";
        const txt = entry.text != null ? String(entry.text) : k;
        const opt = document.createElement("option");
        opt.value = k;
        const mark = ukrOptionMark(gapQ, ei, k);
        const line = txt.replace(/\s+/g, " ").trim();
        opt.textContent = line.length > 110 ? `${mark}. ${line.slice(0, 105)}…` : `${mark}. ${line}`;
        sel.appendChild(opt);
      });

      if (perGapIds && gapQ) {
        const saved = englishDisplayAnswerForQuestion(gapQ, displayMap);
        if (saved) sel.value = String(saved);
        sel.addEventListener("change", () => handleDraftChange(gapQ.id, sel.value));
      } else if (objectAnswerRootId) {
        const bag = englishClozeMergedDraftBag(objectAnswerRootId, gapBagKeys);
        if (bag[gapNum] != null && String(bag[gapNum]).trim() !== "") {
          sel.value = String(bag[gapNum]);
        }
        sel.addEventListener("change", () => {
          const next = { ...englishClozeMergedDraftBag(objectAnswerRootId, gapBagKeys) };
          article.querySelectorAll("select.english-inline-cloze-select[data-gap-key]").forEach((s) => {
            const gk = s.dataset.gapKey;
            if (gk) next[String(gk)] = s.value != null ? String(s.value) : "";
          });
          draftAnswers[objectAnswerRootId] = next;
          applyGlobals();
        });
      } else if (gapQ && gapQ.id != null) {
        const saved = englishDisplayAnswerForQuestion(gapQ, displayMap);
        if (saved) sel.value = String(saved);
        sel.addEventListener("change", () => handleDraftChange(gapQ.id, sel.value));
      }

      const gapWrap = document.createElement("span");
      gapWrap.className = "english-task4-gap";
      const numLab = document.createElement("span");
      numLab.className = "english-task4-gap-num";
      const numStrong = document.createElement("strong");
      numStrong.textContent = `(${gapNum})`;
      numLab.appendChild(numStrong);
      gapWrap.appendChild(numLab);
      gapWrap.appendChild(sel);
      bodyEl.appendChild(gapWrap);

      lastIndex = gapRe.lastIndex;
    }
    const rest = bodyText.slice(lastIndex);
    englishTask4AppendRichRun(bodyEl, rest);

    article.appendChild(bodyEl);
    container.appendChild(article);
  }

  function renderEnglishTask5or6InlineClozeText(container, model, taskItems, displayMap) {
    const fullText = String(model && model.textBody ? model.textBody : "");
    const entriesByGap = model && model.entriesByGap ? model.entriesByGap : {};
    const { title, bodyText } = englishInlineSplitLeadingTitle(fullText);

    const article = document.createElement("div");
    article.className = "english-task4-article";

    if (title) {
      const titleP = document.createElement("p");
      titleP.className = "english-task4-centre-title";
      const st = document.createElement("strong");
      st.textContent = title;
      titleP.appendChild(st);
      article.appendChild(titleP);
    }

    const bodyEl = document.createElement("div");
    bodyEl.className = "english-task4-justify-body";

    const gapRe = /\(\s*(\d+)\s*\)\s*_{2,}/g;
    let lastIndex = 0;
    let m;
    while ((m = gapRe.exec(bodyText)) !== null) {
      const before = bodyText.slice(lastIndex, m.index);
      englishTask4AppendRichRun(bodyEl, before);

      const gapNum = String(m[1]);
      const gapQ = taskItems.find((q) => Number(q.questionNumber) === Number(gapNum));
      const sel = document.createElement("select");
      sel.className = "english-answer-select cloze-select english-inline-cloze-select";
      sel.dataset.gapKey = gapNum;
      if (gapQ && gapQ.id != null) {
        sel.dataset.questionId = String(gapQ.id);
      }
      sel.setAttribute("aria-label", `Питання ${gapNum}: оберіть варіант`);

      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "-- Оберіть --";
      sel.appendChild(empty);

      const entries = Array.isArray(entriesByGap[gapNum]) ? entriesByGap[gapNum] : [];
      entries.forEach((entry, ei) => {
        const k = entry && entry.key != null ? String(entry.key).trim() : "";
        const txt = entry && entry.text != null ? String(entry.text) : k;
        if (!k) return;
        const opt = document.createElement("option");
        opt.value = k;
        const mark = ukrOptionMark(gapQ, ei, k);
        opt.textContent = `${mark}. ${txt.replace(/\s+/g, " ").trim()}`;
        sel.appendChild(opt);
      });

      if (gapQ) {
        const saved = englishDisplayAnswerForQuestion(gapQ, displayMap);
        if (saved) sel.value = String(saved);
        sel.addEventListener("change", () => handleDraftChange(gapQ.id, sel.value));
      }

      const gapWrap = document.createElement("span");
      gapWrap.className = "english-task4-gap";
      const numLab = document.createElement("span");
      numLab.className = "english-task4-gap-num";
      const numStrong = document.createElement("strong");
      numStrong.textContent = `(${gapNum})`;
      numLab.appendChild(numStrong);
      gapWrap.appendChild(numLab);
      gapWrap.appendChild(sel);
      bodyEl.appendChild(gapWrap);

      lastIndex = gapRe.lastIndex;
    }

    const rest = bodyText.slice(lastIndex);
    englishTask4AppendRichRun(bodyEl, rest);

    article.appendChild(bodyEl);
    container.appendChild(article);
  }

  function renderEnglishTask4to6(taskNo, taskItems, displayMap) {
    const taskBlock = document.createElement("div");
    taskBlock.className = "task-block task-block--english";

    const head = document.createElement("h3");
    head.className = "task-title";
    head.textContent = `Task ${taskNo}`;

    const task4Model = Number(taskNo) === 4 ? resolveEnglishTask4InlineModel(taskItems) : null;
    const task56Model =
      Number(taskNo) === 5 || Number(taskNo) === 6
        ? resolveEnglishTask5Or6InlineModel(taskNo, taskItems)
        : null;

    if (task4Model || task56Model) {
      const gapIdsSorted = taskItems
        .filter((q) => {
          const n = Number(q.questionNumber);
          return Number.isFinite(n) && n >= 17 && n <= 22;
        })
        .sort((a, b) => Number(a.questionNumber) - Number(b.questionNumber));
      const clozeDoc = taskItems.find(
        (q) => canonicalType(q && q.type) === "cloze_matching" && String(q.textBody || "").trim() !== ""
      );
      const usePerGap = Number(taskNo) === 4 ? englishTask4UsePerGapQuestionIds(taskItems) : true;
      const saveItems =
        Number(taskNo) === 4
          ? usePerGap && gapIdsSorted.length > 0
            ? gapIdsSorted
            : clozeDoc
              ? [clozeDoc]
              : gapIdsSorted.length > 0
                ? gapIdsSorted
                : taskItems.filter((q) => String(q.textBody || "").trim() !== "").slice(0, 1)
          : taskItems;

      const stemSource =
        taskItems.find((q) => typeof q.instructionHtml === "string" && q.instructionHtml.trim() !== "") ||
        clozeDoc ||
        taskItems.find((q) => String(q.question || "").trim() !== "") ||
        taskItems[0];
      const imgSource = taskItems.find((q) => q.image) || stemSource;

      taskBlock.classList.add("english-grouped-question", "english-task4-inline-gap");
      taskBlock.dataset.questionIds = saveItems.map((q) => String(q.id)).join(",");

      taskBlock.appendChild(head);

      if (stemSource && String(stemSource.instructionHtml || "").trim() !== "") {
        const ins = document.createElement("div");
        ins.className = "task-instruction q-instruction";
        let html = String(stemSource.instructionHtml).trim();
        html = html.replace(
          /^\s*<p[^>]*>\s*(?:<strong>|<b>)?\s*Task\s*4[^<]*<\/(?:strong|b)>?\s*<\/p>\s*/i,
          ""
        );
        ins.innerHTML = html;
        taskBlock.appendChild(ins);
      } else if (stemSource && String(stemSource.question || "").trim() !== "") {
        const stem = document.createElement("div");
        stem.className = "question-text question-text-body english-task4-stem";
        setRichText(stem, String(stemSource.question).trim(), isHtmlQuestion(stemSource));
        taskBlock.appendChild(stem);
      }

      if (Number(taskNo) === 4 && imgSource && imgSource.image) {
        const img = document.createElement("img");
        img.src = imgSource.image;
        img.alt = "";
        img.className = "question-stem-image english-task4-stem-image";
        img.loading = "lazy";
        taskBlock.appendChild(img);
      }

      const textWrap = document.createElement("div");
      textWrap.className =
        "question-text question-text-body english-task4-inline-text english-task4-inline-text--rich";
      if (task4Model) {
        renderEnglishTask4InlineClozeText(textWrap, task4Model, taskItems, displayMap);
      } else {
        renderEnglishTask5or6InlineClozeText(textWrap, task56Model, taskItems, displayMap);
      }
      taskBlock.appendChild(textWrap);

      buildEnglishGroupedSaveBar(taskBlock, saveItems.length ? saveItems : taskItems);
      return taskBlock;
    }

    const source = taskItems.find(
      (q) =>
        (typeof q.instructionHtml === "string" && q.instructionHtml.trim() !== "") ||
        (typeof q.textBody === "string" && q.textBody.trim() !== "") ||
        (typeof q.question === "string" && q.question.trim() !== "")
    );
    taskBlock.appendChild(head);

    if (source) {
      if (source.instructionHtml && String(source.instructionHtml).trim() !== "") {
        const ins = document.createElement("div");
        ins.className = "task-instruction q-instruction";
        let html = String(source.instructionHtml).trim();
        if (Number(taskNo) === 4) {
          html = html.replace(
            /^\s*<p[^>]*>\s*(?:<strong>|<b>)?\s*Task\s*4[^<]*<\/(?:strong|b)>?\s*<\/p>\s*/i,
            ""
          );
        }
        ins.innerHTML = html;
        taskBlock.appendChild(ins);
      }

      const textWrap = document.createElement("div");
      textWrap.className = "question-text question-text-body english-inline-text";
      if (source.textBody && String(source.textBody).trim() !== "") {
        textWrap.textContent = String(source.textBody).trim();
      } else if (source.question && String(source.question).trim() !== "") {
        setRichText(textWrap, String(source.question).trim(), isHtmlQuestion(source));
      }
      taskBlock.appendChild(textWrap);
    }

    const imageSource = taskItems.find((q) => q.image);
    if (imageSource && imageSource.image) {
      const img = document.createElement("img");
      img.src = imageSource.image;
      img.alt = "";
      img.className = "question-stem-image";
      img.loading = "lazy";
      taskBlock.appendChild(img);
    }

    taskItems.forEach((q) => {
      const row = document.createElement("div");
      row.className = "task-question-row";
      const qNum = Number(q.questionNumber);
      const number = Number.isFinite(qNum) ? qNum : "";

      const marker = document.createElement("span");
      marker.className = "question-number";
      marker.textContent = number ? `(${number})` : "";
      row.appendChild(marker);
      row.appendChild(buildEnglishSelect(q, displayMap));
      taskBlock.appendChild(row);
    });

    buildEnglishGroupedSaveBar(taskBlock, taskItems);
    return taskBlock;
  }

  function buildEnglishQuestionCard(question, navIndex, displayMap) {
    const article = document.createElement("article");
    article.className = "q-card english-question";
    article.id = `q-${question.id}`;
    article.dataset.questionId = String(question.id);
    article.dataset.navIndex = String(navIndex);
    if (question.subject) article.dataset.subject = String(question.subject);

    const stem = document.createElement("div");
    stem.className = "q-card__stem question";
    const qNum = Number(question.questionNumber);
    const number = Number.isFinite(qNum) ? qNum : navIndex + 1;

    const numberEl = document.createElement("div");
    numberEl.className = "question-number";
    numberEl.textContent = String(number);

    const textEl = document.createElement("div");
    textEl.className = "question-text question-text-body";
    textEl.textContent = String(question.question || "").trim();

    stem.appendChild(numberEl);
    stem.appendChild(textEl);
    article.appendChild(stem);

    const body = document.createElement("div");
    body.className = "q-card__body";
    const row = document.createElement("label");
    row.className = "english-dropdown-row";
    const select = document.createElement("select");
    select.className = "english-answer-select cloze-select";
    select.setAttribute("aria-label", `Відповідь для питання ${number}`);

    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "-- Оберіть --";
    select.appendChild(empty);

    englishAnswerKeysForQuestion(question).forEach((key, ki) => {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = ukrOptionMark(question, ki, key);
      select.appendChild(opt);
    });

    const saved = englishDisplayAnswerForQuestion(question, displayMap);
    if (saved) select.value = saved;
    select.addEventListener("change", () => handleDraftChange(question.id, select.value));
    row.appendChild(select);
    body.appendChild(row);
    article.appendChild(body);

    appendSaveFooter(article, question);
    return article;
  }

  function renderEnglishTasks(questions) {
    const list = getRenderableEnglishQuestions(questions);
    const TASKS = [1, 2, 3, 4, 5, 6];
    const displayMap = buildDisplayAnswersMap();
    const navIndexById = new Map(list.map((q, i) => [String(q.id), i]));

    TASKS.forEach((taskNo) => {
      const taskItems = list.filter((q) => englishTaskIndexFromQuestionNumber(q.questionNumber) === taskNo);
      if (taskItems.length === 0) return;

      let taskBlock = null;
      if (taskNo === 1) {
        taskBlock = renderEnglishTask1(taskNo, taskItems, displayMap);
      } else if (taskNo === 2 || taskNo === 3) {
        taskBlock = renderEnglishTask2or3(taskNo, taskItems, displayMap);
      } else if (taskNo >= 4 && taskNo <= 6) {
        taskBlock = renderEnglishTask4to6(taskNo, taskItems, displayMap);
      } else {
        taskBlock = document.createElement("div");
        taskBlock.className = "task-block";
        const head = document.createElement("h3");
        head.className = "task-title";
        head.textContent = `Task ${taskNo}`;
        taskBlock.appendChild(head);
        taskItems.forEach((q, idx) => {
          const card = buildEnglishQuestionCard(q, idx, displayMap);
          taskBlock.appendChild(card);
        });
      }

      if (taskItems[0] && taskItems[0].id) {
        taskBlock.id = `q-${taskItems[0].id}`;
        taskBlock.dataset.navIndex = String(navIndexById.get(String(taskItems[0].id)) || 0);
      }

      els.questionsContainer.appendChild(taskBlock);
    });
  }

  function getMergedRootDraft(rootId) {
    const savedRoot = savedAnswers[rootId];
    const draftRoot = draftAnswers[rootId];
    const s =
      typeof savedRoot === "object" && savedRoot !== null && !Array.isArray(savedRoot) ? { ...savedRoot } : {};
    const d =
      typeof draftRoot === "object" && draftRoot !== null && !Array.isArray(draftRoot) ? { ...draftRoot } : {};
    return { ...s, ...d };
  }

  function buildDisplayAnswersMap() {
    const out = { ...savedAnswers };
    Object.keys(draftAnswers || {}).forEach((k) => {
      if (draftAnswers[k] !== undefined) out[k] = cloneAnswer(draftAnswers[k]);
    });
    return out;
  }

  function handleDraftChange(questionId, answer) {
    const q = findQuestionById(questionId);
    const nest = q && englishNestedRoot(q);
    if (nest) {
      const merged = getMergedRootDraft(nest.rootId);
      merged[nest.slot] = answer;
      draftAnswers[nest.rootId] = merged;
    } else {
      draftAnswers[questionId] = cloneAnswer(answer);
    }
    applyGlobals();
  }

  function resolveSaveTarget(questionId) {
    const q = findQuestionById(questionId);
    if (!q) {
      return { commitId: questionId, collectQuestion: q, scopeSelector: `#q-${questionId}` };
    }
    const nest = englishNestedRoot(q);
    if (nest) {
      const rootQ = findQuestionById(nest.rootId);
      return {
        commitId: nest.rootId,
        collectQuestion: rootQ || q,
        scopeSelector: `#q-${nest.rootId}`,
      };
    }
    return { commitId: questionId, collectQuestion: q, scopeSelector: `#q-${englishNavTargetQuestionId(q)}` };
  }

  function collectAnswerFromQuestion(question, scopeRoot) {
    if (!question) return undefined;
    const root =
      scopeRoot ||
      document.querySelector(resolveSaveTarget(question.id).scopeSelector) ||
      document.getElementById(`q-${question.id}`);
    if (!root) return undefined;

    if (isEnglishSubject(question)) {
      const tEn = canonicalType(question.type);
      if (
        tEn === "single" ||
        (tEn === "cloze_matching" &&
          (!Array.isArray(question.clozeGaps) || question.clozeGaps.length === 0))
      ) {
        const englishSelect = root.querySelector("select.english-answer-select, select.cloze-select");
        if (englishSelect) return String(englishSelect.value || "");
      }
    }

    const t = canonicalType(question.type);

    if (t === "single") {
      const radio = root.querySelector(`input[type="radio"][name="a_${question.id}"]:checked`);
      if (radio) return radio.value;
      const sel = root.querySelector("select.english-answer-select, select.cloze-select");
      if (sel) return sel.value;
      return "";
    }

    if (t === "multi_select") {
      const vals = [];
      root.querySelectorAll('.multi-opt input[type="checkbox"]:checked').forEach((inp) => {
        vals.push(String(inp.value));
      });
      return vals.sort();
    }

    if (t === "match") {
      if (root.querySelector(".match-drag__layout")) {
        const bag = {};
        root.querySelectorAll(".match-drag__drop").forEach((drop) => {
          const rk = drop.dataset.rowKey;
          const chip = drop.querySelector(".match-drag__chip");
          if (!rk || !chip) return;
          const ck = chip.dataset.colKey;
          if (ck) bag[String(rk)] = String(ck);
        });
        return bag;
      }
      if (root.querySelector("table.match-grid-table")) {
        const bag = {};
        root.querySelectorAll(".match-cell.match-cell--selected").forEach((cell) => {
          const rk = cell.dataset.rowKey;
          const ck = cell.dataset.colKey;
          if (rk && ck) bag[String(rk)] = String(ck);
        });
        return bag;
      }
      if (isEnglishSubject(question)) {
        const bag = {};
        root.querySelectorAll("select[data-question-id]").forEach((sel) => {
          const qid = String(sel.getAttribute("data-question-id") || "").trim();
          if (!qid) return;
          const qq = findQuestionById(qid);
          if (!qq || !isEnglishSubject(qq)) return;
          const qn = Number(qq.questionNumber);
          if (!Number.isFinite(qn)) return;
          const v = String(sel.value || "").trim();
          if (v !== "") bag[String(qn)] = v;
        });
        if (Object.keys(bag).length > 0) return bag;
      }
      const left = question.left || [];
      const leftKeys = Array.isArray(question.leftKeys) ? question.leftKeys : [];
      const bag = {};
      const rows = root.querySelectorAll(".match-grid .match-row");
      rows.forEach((row, index) => {
        const mapKey =
          (Array.isArray(leftKeys) && leftKeys[index] != null && String(leftKeys[index]).trim() !== ""
            ? leftKeys[index]
            : left[index]) ?? String(index);
        const sel = row.querySelector("select");
        if (!sel) return;
        bag[String(mapKey)] = sel.value;
      });
      return bag;
    }

    if (t === "sequence") {
      const items = question.sequenceItems || [];
      const n = items.length;
      const selects = root.querySelectorAll(".cloze-gap-row select.cloze-select");
      const next = [];
      for (let i = 0; i < n; i++) {
        const sel = selects[i];
        next.push(sel && sel.value != null ? String(sel.value) : "");
      }
      return next;
    }

    if (t === "open") {
      const inp = root.querySelector("input.open-answer-input");
      return inp ? String(inp.value).trim() : "";
    }

    if (t === "structured_open") {
      const subs = Array.isArray(question.subQuestions) ? question.subQuestions : [];
      const bag = {};
      const rows = root.querySelectorAll(".structured-sub-row");
      rows.forEach((row, i) => {
        const sub = subs[i];
        const key = sub && sub.key != null ? String(sub.key) : "";
        const inp = row.querySelector("input.open-answer-input");
        if (key) bag[key] = inp ? String(inp.value).trim() : "";
      });
      return bag;
    }

    if (t === "cloze_matching") {
      const gaps = Array.isArray(question.clozeGaps) ? question.clozeGaps : [];
      if (gaps.length > 0) {
        const inline = root.querySelector(".english-task4-inline-text");
        if (inline) {
          const bag = {};
          gaps.forEach((gapKey) => {
            const sel = inline.querySelector(`select[data-gap-key="${String(gapKey)}"]`);
            bag[String(gapKey)] = sel && sel.value != null ? String(sel.value) : "";
          });
          return bag;
        }
        const bag = {};
        const selects = root.querySelectorAll(".cloze-gap-row select.cloze-select");
        gaps.forEach((gapKey, i) => {
          const sel = selects[i];
          bag[String(gapKey)] = sel && sel.value != null ? String(sel.value) : "";
        });
        return bag;
      }
      const sel = root.querySelector("select.cloze-select");
      return sel ? sel.value : "";
    }

    return undefined;
  }

  function flashSaveUi(btn, statusEl, ok) {
    const prev = btn.textContent;
    if (ok) {
      btn.textContent = "Збережено";
      if (statusEl) {
        statusEl.textContent = "Відповідь збережено";
        statusEl.classList.add("is-success");
      }
      window.setTimeout(() => {
        btn.textContent = prev || "Зберегти відповідь";
        if (statusEl) {
          statusEl.textContent = "";
          statusEl.classList.remove("is-success");
        }
      }, 1600);
    } else {
      if (statusEl) {
        statusEl.textContent = "Не вдалося зберегти";
        statusEl.classList.remove("is-success");
      }
      window.setTimeout(() => {
        if (statusEl) statusEl.textContent = "";
      }, 2400);
    }
  }

  function appendSaveFooter(scopeEl, question, opts) {
    if (!scopeEl || !question) return;
    const bar = document.createElement("div");
    bar.className = "q-save-bar" + (opts && opts.compact ? " q-save-bar--compact" : "");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-save-answer";
    btn.textContent = "Зберегти відповідь";
    const status = document.createElement("span");
    status.className = "q-save-status";
    btn.addEventListener("click", () => handleSaveAnswerClick(question.id, btn, status, scopeEl));
    bar.appendChild(btn);
    bar.appendChild(status);
    scopeEl.appendChild(bar);
  }

  function handleSaveAnswerClick(questionId, btn, statusEl, scopeEl) {
    if (
      scopeEl &&
      scopeEl.nodeType === 1 &&
      scopeEl.classList.contains("english-grouped-question") &&
      (scopeEl.dataset.saveQuestionIds || scopeEl.dataset.questionIds)
    ) {
      const ids = String(scopeEl.dataset.saveQuestionIds || scopeEl.dataset.questionIds || "")
        .split(",")
        .map((x) => String(x || "").trim())
        .filter(Boolean);
      if (ids.length === 0) return;
      if (btn) btn.disabled = true;
      saveQueue = saveQueue
        .then(async () => {
          for (const qid of ids) {
            const q = findQuestionById(qid);
            if (!q) continue;
            let answer;
            const tQ = canonicalType(q.type);
            if (
              tQ === "match" ||
              tQ === "matching" ||
              tQ === "sequence" ||
              tQ === "multi_select" ||
              tQ === "structured_open" ||
              (tQ === "cloze_matching" && Array.isArray(q.clozeGaps) && q.clozeGaps.length > 0)
            ) {
              answer = collectAnswerFromQuestion(q, scopeEl);
            } else {
              const sel = scopeEl.querySelector(`select[data-question-id="${String(qid)}"]`);
              answer = sel ? String(sel.value || "") : "";
            }
            const target = resolveSaveTarget(qid);
            const commitId = target && target.commitId ? target.commitId : qid;
            const payloadAnswer = qid !== commitId ? getMergedRootDraft(commitId) : answer;
            if (qid !== commitId) {
              const nest = englishNestedRoot(q);
              if (nest) payloadAnswer[nest.slot] = answer;
            }

            const res = await fetch("/save-answer", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ sessionId, questionId: commitId, answer: payloadAnswer }),
            });
            const data = await res.json();
            if (!res.ok || data.success === false) throw new Error("save failed");
            savedAnswers[commitId] = cloneAnswer(payloadAnswer);
            delete draftAnswers[commitId];
          }
          persistLocalAnswers();
          renderQuestionNav(navQuestionsForCurrentSubject(), savedAnswers);
          applyGlobals();
          flashSaveUi(btn, statusEl, true);
        })
        .catch((e) => {
          console.error("handleSaveAnswerClick grouped", e);
          flashSaveUi(btn, statusEl, false);
        })
        .then(() => {
          if (btn) btn.disabled = false;
        });
      return;
    }

    const target = resolveSaveTarget(questionId);
    const q = target.collectQuestion;
    if (!q) return;
    let rootEl = null;
    if (scopeEl && scopeEl.nodeType === 1) {
      if (scopeEl.classList.contains("english-task4-inline-gap")) rootEl = scopeEl;
      else if (scopeEl.classList.contains("english-grouped-question")) rootEl = scopeEl;
    }
    if (!rootEl) {
      rootEl =
        document.querySelector(target.scopeSelector) || document.getElementById(`q-${target.commitId}`);
    }
    const answer = collectAnswerFromQuestion(q, rootEl);
    if (btn) btn.disabled = true;
    saveQueue = saveQueue
      .then(async () => {
        const res = await fetch("/save-answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, questionId: target.commitId, answer }),
        });
        const data = await res.json();
        if (!res.ok || data.success === false) throw new Error("save failed");
        savedAnswers[target.commitId] = cloneAnswer(answer);
        delete draftAnswers[target.commitId];
        persistLocalAnswers();
        renderQuestionNav(navQuestionsForCurrentSubject(), savedAnswers);
        applyGlobals();
        flashSaveUi(btn, statusEl, true);
      })
      .catch((e) => {
        console.error("handleSaveAnswerClick", e);
        flashSaveUi(btn, statusEl, false);
      })
      .then(() => {
        if (btn) btn.disabled = false;
      });
  }

  function commitSavedAnswer(questionId, answer) {
    savedAnswers[questionId] = cloneAnswer(answer);
    delete draftAnswers[questionId];
    persistLocalAnswers();
    renderQuestionNav(navQuestionsForCurrentSubject(), savedAnswers);
    applyGlobals();
    saveQueue = saveQueue.then(async () => {
      try {
        const res = await fetch("/save-answer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, questionId, answer }),
        });
        const data = await res.json();
        if (!res.ok || data.success === false) throw new Error("save failed");
      } catch (e) {
        console.error("commitSavedAnswer", e);
      }
    });
  }

  /** Публічний API для рідкісних викликів; не використовується як onChange у рендері питань. */
  window.saveAnswer = commitSavedAnswer;

  /* ---------- header ---------- */

  /** Одноразова синхронізація таймера та статусу сесії із сервером. */
  async function resyncStudentTimer() {
    try {
      const r = await fetch(`/session/${sessionId}`, { cache: "no-store" });
      const d = await r.json();
      if (d.success && d.session && (d.session.isFinished || d.session.status === "finished")) {
        handleSessionClosed("Сесію достроково завершено адміністратором.");
        return;
      }
      if (d.success && d.timer) setSessionPaused(!!d.timer.paused);
      if (d.success && d.timer && typeof d.timer.timeLeftSeconds === "number") {
        if (d.timer.phase && d.timer.phase !== "break") {
          timerPhase = d.timer.phase;
        }
        const nextTimerUpdatedAt = d.timer.timerUpdatedAt ? String(d.timer.timerUpdatedAt) : null;
        if (nextTimerUpdatedAt && nextTimerUpdatedAt !== lastTimerUpdatedAt) {
          showToast("Час на виконання тесту було змінено адміністратором.");
        }
        if (nextTimerUpdatedAt) {
          lastTimerUpdatedAt = nextTimerUpdatedAt;
        }
        timeLeftSeconds = d.timer.timeLeftSeconds;
      }
    } catch (_) {}
  }

  /* ---------- WebSocket (Pusher): таймер і дострокове завершення в реальному часі ---------- */
  let studentRtStarted = false;
  let studentRtConnected = false;

  function loadPusherScript() {
    return new Promise((resolve, reject) => {
      if (window.Pusher) return resolve();
      const s = document.createElement("script");
      s.src = "https://cdnjs.cloudflare.com/ajax/libs/pusher/8.4.0/pusher.min.js";
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function startStudentRealtime() {
    if (studentRtStarted) return;
    studentRtStarted = true;
    try {
      const cfg = await (await fetch("/realtime-config", { cache: "no-store" })).json();
      if (!cfg || !cfg.enabled) return;
      await loadPusherScript();
      let pcNum = "";
      let u = {};
      try {
        pcNum = localStorage.getItem("nmt-computer") || "";
        u = JSON.parse(localStorage.getItem("user") || "{}") || {};
      } catch (_) {}
      const pusher = new window.Pusher(cfg.key, {
        cluster: cfg.cluster,
        forceTLS: true,
        authEndpoint: "/realtime/auth",
        auth: {
          params: {
            number: pcNum,
            page: "test",
            sid: sessionId || "",
            login: u.username || "",
            name: `${u.surname || ""} ${u.name || ""}`.trim(),
          },
        },
      });
      if (pcNum) pusher.subscribe("presence-pc"); // присутність: адмінка бачить комп'ютер на зв'язку
      pusher.connection.bind("connected", () => {
        studentRtConnected = true;
        resyncStudentTimer(); // звіряємось після (пере)підключення, щоб не пропустити зміни
      });
      pusher.connection.bind("state_change", (s) => {
        if (s.current !== "connected") studentRtConnected = false;
      });
      const channel = pusher.subscribe(cfg.channel);
      // адмін змінив час для всіх активних сесій
      const applyAdminTimer = (e) => {
        if (timerMode !== "student" || timerPhase === "break") return;
        const secs = Number(e && e.seconds);
        if (!Number.isFinite(secs)) return;
        timeLeftSeconds = Math.max(0, Math.floor(secs));
        if (e.updatedAt) lastTimerUpdatedAt = String(e.updatedAt);
        showToast("Час на виконання тесту було змінено адміністратором.");
        tickTimer();
      };
      channel.bind("timer-set", applyAdminTimer);
      // адмін змінив час лише для групи комп'ютерів — подія містить перелік сесій
      channel.bind("timer-set-ids", (e) => {
        if (e && Array.isArray(e.sessionIds) && sessionId && e.sessionIds.includes(String(sessionId))) applyAdminTimer(e);
      });
      // адмін додав або забрав час у переліку сесій — зсуваємо власний залишок
      channel.bind("timer-shift", (e) => {
        if (timerMode !== "student" || timerPhase === "break") return;
        if (!e || !Array.isArray(e.sessionIds) || !sessionId || !e.sessionIds.includes(String(sessionId))) return;
        const delta = Number(e.delta);
        if (!Number.isFinite(delta) || !delta) return;
        timeLeftSeconds = Math.max(0, Math.max(0, timeLeftSeconds) + Math.round(delta));
        if (e.updatedAt) lastTimerUpdatedAt = String(e.updatedAt);
        showToast("Час на виконання тесту було змінено адміністратором.");
        tickTimer();
      });
      // адмін достроково завершив саме цю сесію
      // команди адміна для цього комп'ютера
      channel.bind("pc-block", (e) => {
        if (e && e.number === pcNum) {
          if (e.blocked) showComputerBlocked();
          else document.getElementById("pcBlockedOverlay")?.remove();
        }
      });
      channel.bind("pc-set", (e) => {
        if (e && e.from === pcNum && e.to) {
          pcNum = String(e.to);
          try {
            localStorage.setItem("nmt-computer", pcNum);
          } catch (_) {}
          // перепідключаємо присутність уже з новим номером
          try {
            pusher.config.auth = { params: { ...(pusher.config.auth && pusher.config.auth.params), number: pcNum } };
            pusher.disconnect();
            setTimeout(() => pusher.connect(), 300);
          } catch (_) {}
        }
      });
      // адмін закрив тестування — сесії учнів завершено, повертаємо на сторінку входу
      channel.bind("exam-gate", (e) => {
        if (!e || e.testingOpen !== false || isServiceTestAccount()) return;
        handleSessionClosed("Тестування закрито адміністратором. Вашу сесію завершено, збережені відповіді зараховано.");
      });
      // інструктор зняв попередження або розблокував анульований тест
      channel.bind("session-unblock", (e) => {
        if (!e || !sessionId || String(e.sessionId) !== String(sessionId)) return;
        if (e.restored) {
          restoreAfterUnblock();
          return;
        }
        if (fullscreenSessionRow) fullscreenSessionRow.fullscreenExitCount = 0;
        showToast("Інструктор зняв попередження. Працюйте далі.");
      });
      // адмін призупинив або продовжив саме цю сесію
      channel.bind("session-pause", (e) => {
        if (!e || !sessionId || String(e.sessionId) !== String(sessionId)) return;
        setSessionPaused(!!e.paused, e.timeLeftSeconds);
        tickTimer();
      });
      channel.bind("session-closed", (e) => {
        if (e && sessionId && String(e.sessionId) === String(sessionId)) {
          handleSessionClosed("Сесію достроково завершено адміністратором.");
        }
      });
    } catch (_) {
      /* без WebSocket працює звичайне опитування раз на кілька секунд */
    }
  }

  /* ---------- номер комп'ютера: пінг і блокування ---------- */

  function showComputerBlocked() {
    if (document.getElementById("pcBlockedOverlay")) return;
    const o = document.createElement("div");
    o.id = "pcBlockedOverlay";
    o.style.cssText =
      "position:fixed;inset:0;z-index:99999;background:rgba(15,28,70,.92);display:flex;align-items:center;justify-content:center;padding:20px;";
    o.innerHTML =
      '<div style="background:#fff;border-radius:20px;padding:30px 26px;max-width:420px;text-align:center;border-top:6px solid #c62828;font-family:Segoe UI,Arial,sans-serif">' +
      '<div style="font-size:2.6rem">🔒</div><h2 style="margin:8px 0;color:#1f3c88">Комп\'ютер заблоковано</h2>' +
      '<p style="color:#54627f;line-height:1.5;margin:0">Цей комп\'ютер заблоковано адміністратором. Зверніться до організатора.</p></div>';
    document.body.appendChild(o);
  }


  /* ---------- пауза сесії (вмикає адміністратор) ---------- */
  let sessionPaused = false;

  function setSessionPaused(paused, secondsLeft) {
    const n = Number(secondsLeft);
    if (secondsLeft != null && Number.isFinite(n)) timeLeftSeconds = Math.max(0, Math.floor(n));
    if (paused === sessionPaused) return;
    sessionPaused = paused;
    const old = document.getElementById("sessionPausedOverlay");
    if (!paused) {
      if (old) old.remove();
      showToast("Сесію продовжено. Можна працювати далі.");
      return;
    }
    if (old) return;
    try {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    } catch (_) {}
    const o = document.createElement("div");
    o.id = "sessionPausedOverlay";
    o.tabIndex = -1;
    o.style.cssText =
      "position:fixed;inset:0;z-index:99998;background:rgba(15,28,70,.92);display:flex;align-items:center;justify-content:center;padding:20px;";
    o.innerHTML =
      '<div style="background:#fff;border-radius:20px;padding:30px 26px;max-width:440px;text-align:center;border-top:6px solid #f5a623;font-family:Segoe UI,Arial,sans-serif">' +
      '<div style="font-size:2.6rem">⏸</div><h2 style="margin:8px 0;color:#1f3c88">Тестування призупинено</h2>' +
      '<p style="color:#54627f;line-height:1.5;margin:0">Адміністратор тимчасово призупинив вашу сесію. Час зупинено — він не втрачається. Зачекайте, доки сесію продовжать.</p></div>';
    // поки пауза — клавіатура не доходить до питань під заставкою
    o.addEventListener("keydown", (ev) => ev.stopPropagation());
    document.body.appendChild(o);
    try {
      o.focus();
    } catch (_) {}
  }

  function startTimerDisplay() {
    if (timerInterval) clearInterval(timerInterval);
    clearStudentResync();
    tickTimer();
    timerInterval = setInterval(tickTimer, 1000);
    startStudentRealtime();
    if (timerMode === "student" && timerPhase !== "break") {
      let resyncTick = 0;
      studentTimerResyncId = setInterval(() => {
        // коли WebSocket на зв'язку — звіряємо рідше (раз на ~30 с); інакше кожні 5 с
        if (studentRtConnected && ++resyncTick % 6 !== 0) return;
        resyncStudentTimer();
      }, 5000);
    }
  }

  function tickTimer() {
    if (!els.timer) return;
    if (timerMode === "student" && timerPhase === "break") {
      els.timer.textContent = "—";
      return;
    }
    if (sessionPaused) {
      // на паузі показуємо залишок, але не зменшуємо його
      const t = Math.max(0, timeLeftSeconds);
      els.timer.textContent = `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
      return;
    }
    if (timeLeftSeconds <= 0) {
      els.timer.textContent = "0:00:00";
      if (timerMode === "student" && timerPhase === "block1" && !block1ExpiredAnnounced) {
        block1ExpiredAnnounced = true;
        alert(
          "Час першого етапу вичерпано. Натисніть «Завершити роботу над тестом», щоб перейти до перерви."
        );
      }
      return;
    }
    const h = Math.floor(timeLeftSeconds / 3600);
    const m = Math.floor((timeLeftSeconds % 3600) / 60);
    const s = timeLeftSeconds % 60;
    els.timer.textContent = `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    timeLeftSeconds -= 1;
  }

  function stopTestTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    clearStudentResync();
  }

  function getFullscreenElementNow() {
    const d = document;
    return (
      d.fullscreenElement ||
      d.webkitFullscreenElement ||
      d.mozFullScreenElement ||
      d.msFullscreenElement ||
      null
    );
  }

  function requestTestFullscreen() {
    const el = document.documentElement;
    if (typeof el.requestFullscreen === "function") return el.requestFullscreen();
    if (typeof el.webkitRequestFullscreen === "function") return el.webkitRequestFullscreen();
    if (typeof el.mozRequestFullScreen === "function") return el.mozRequestFullScreen();
    if (typeof el.msRequestFullscreen === "function") return el.msRequestFullscreen();
    return Promise.reject(new Error("fullscreen unsupported"));
  }

  function teardownFullscreenAntiCheatListeners() {
    if (!antiCheatFsHandler) return;
    const fn = antiCheatFsHandler;
    document.removeEventListener("fullscreenchange", fn);
    document.removeEventListener("webkitfullscreenchange", fn);
    document.removeEventListener("mozfullscreenchange", fn);
    document.removeEventListener("MSFullscreenChange", fn);
    antiCheatFsHandler = null;
    antiCheatEnabled = false;
  }

  function attachFullscreenAntiCheatListeners() {
    if (antiCheatFsHandler) return;
    antiCheatFsHandler = function () {
      requestAnimationFrame(handleFullscreenStateChange);
    };
    document.addEventListener("fullscreenchange", antiCheatFsHandler);
    document.addEventListener("webkitfullscreenchange", antiCheatFsHandler);
    document.addEventListener("mozfullscreenchange", antiCheatFsHandler);
    document.addEventListener("MSFullscreenChange", antiCheatFsHandler);
    antiCheatEnabled = true;
  }

  function afterFullscreenEntered() {
    attachFullscreenAntiCheatListeners();
    const row = fullscreenSessionRow || {};
    const serverCount = Number(row.fullscreenExitCount) || 0;
    if (serverCount >= 1 && !getFullscreenElementNow()) {
      void requestTestFullscreen().catch(() => {});
    }
  }

  /** Автовхід у fullscreen; якщо браузер блокує без жесту — перший клік/тач на сторінці вмикає режим. */
  async function beginExamFullscreen() {
    if (testAnnulledByFullscreen) return;
    if (getFullscreenElementNow()) {
      afterFullscreenEntered();
      return;
    }
    try {
      await requestTestFullscreen();
    } catch (_e) {
      const arm = function armEnterFs() {
        void requestTestFullscreen()
          .then(() => {
            document.removeEventListener("pointerdown", arm, true);
            afterFullscreenEntered();
          })
          .catch(() => {});
      };
      document.addEventListener("pointerdown", arm, { capture: true });
      return;
    }
    afterFullscreenEntered();
  }

  function clearSessionStorageForFinish() {
    try {
      localStorage.removeItem("currentSessionId");
      localStorage.removeItem("currentBlock");
      localStorage.removeItem(`answers_${sessionId}`);
    } catch (_) {}
  }

  /* ---------- розблокування анульованого тесту інструктором ---------- */
  let annulWatchId = null;

  /** Тест знову активний: повертаємо сесію в браузер і перезавантажуємо сторінку — вона відкриється на тому ж місці. */
  function restoreAfterUnblock() {
    if (annulWatchId) clearInterval(annulWatchId);
    try {
      localStorage.setItem("currentSessionId", String(sessionId));
      localStorage.setItem("currentBlock", String(currentBlock));
    } catch (_) {}
    window.location.reload();
  }

  /** Запасний шлях без WebSocket: поки показано «Тест анульовано», час від часу питаємо сервер. */
  function startAnnulledUnblockWatch() {
    if (annulWatchId || !sessionId) return;
    annulWatchId = setInterval(async () => {
      try {
        const r = await fetch(`/session/${sessionId}`, { cache: "no-store" });
        const d = await r.json();
        const s = d && d.success ? d.session : null;
        if (s && !s.annulled && !s.isFinished && s.status !== "finished") restoreAfterUnblock();
      } catch (_) {}
    }, 5000);
  }

  function applyAnnulledFullscreenUi() {
    startAnnulledUnblockWatch();
    testAnnulledByFullscreen = true;
    if (els.finishBtn) els.finishBtn.disabled = true;
    teardownFullscreenAntiCheatListeners();
    stopTestTimer();
    showFinishModal("modalFullscreenWarning", false);
    showFinishModal("modalTestAnnulled", true);
    clearSessionStorageForFinish();
    document.body.classList.add("test-annulled");
  }

  function handleFullscreenStateChange() {
    if (!antiCheatEnabled || testAnnulledByFullscreen) return;
    if (getFullscreenElementNow()) {
      showFinishModal("modalFullscreenWarning", false);
      return;
    }
    /* Перемикання на іншу вкладку — не штрафуємо і не показуємо попередження */
    if (document.hidden || document.visibilityState === "hidden") {
      return;
    }
    void handleLeftFullscreen();
  }

  const CHEAT_WARNING_TEXT = "Увага! Зафіксовано порушення";

  /** Голос для озвучки: український, інакше російський (читає український текст розбірливо), інакше типовий. */
  function pickCheatWarningVoice() {
    const voices = window.speechSynthesis.getVoices() || [];
    const byLang = (prefix) => voices.find((v) => String(v.lang || "").toLowerCase().replace("_", "-").startsWith(prefix));
    return byLang("uk") || byLang("ru") || null;
  }

  /** Записана фраза; якщо файла немає або він не відтворюється — запасний варіант через синтез мовлення. */
  /** Змінюйте після перегенерації записів — інакше браузер гратиме стару фразу з кешу. */
  const CHEAT_WARNING_AUDIO_VERSION = "4";
  const CHEAT_WARNING_AUDIO_SRC = "/audio/cheat-warning.mp3?v=" + CHEAT_WARNING_AUDIO_VERSION;
  /** Записи з номером ПК («…Місце номер N») є для N = 1..100: scripts/generate_cheat_warning_audio.py */
  const CHEAT_WARNING_NUMBERED_MAX = 100;

  /** Файл з номером цього комп'ютера; для нечислових номерів чи поза діапазоном — загальна фраза без номера. */
  function cheatWarningAudioSrc() {
    let pc = "";
    try {
      pc = String(localStorage.getItem("nmt-computer") || "").trim();
    } catch (_) {}
    if (/^\d{1,4}$/.test(pc)) {
      const n = parseInt(pc, 10);
      if (n >= 1 && n <= CHEAT_WARNING_NUMBERED_MAX) return `/audio/cheat-warning/${n}.mp3?v=${CHEAT_WARNING_AUDIO_VERSION}`;
    }
    return CHEAT_WARNING_AUDIO_SRC;
  }

  function playCheatAudio(src) {
    const a = new Audio(src);
    a.volume = 1;
    return a.play();
  }

  /* Підвантажуємо файл заздалегідь, щоб фраза звучала без затримки */
  try {
    const warm = new Audio(cheatWarningAudioSrc());
    warm.preload = "auto";
    warm.load();
  } catch (_) {}

  let cheatSignalCtx = null;

  /**
   * Сигнал уваги перед фразою: три короткі гудки (Web Audio, без файла).
   * Проміс завершується, коли сигнал відзвучав; якщо звук недоступний — одразу.
   */
  function playCheatSignal() {
    return new Promise((resolve) => {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return resolve();
        if (!cheatSignalCtx) cheatSignalCtx = new Ctx();
        const ctx = cheatSignalCtx;
        if (ctx.state === "suspended") void ctx.resume().catch(() => {});
        const BEEP = 0.24;
        const GAP = 0.08;
        const COUNT = 3;
        const t0 = ctx.currentTime + 0.03;
        for (let i = 0; i < COUNT; i++) {
          const start = t0 + i * (BEEP + GAP);
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          /* м'який тон: синусоїда, плавне наростання і затухання, без різких країв */
          osc.type = "sine";
          osc.frequency.value = 660;
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.linearRampToValueAtTime(0.22, start + 0.04);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + BEEP);
          osc.connect(gain).connect(ctx.destination);
          osc.start(start);
          osc.stop(start + BEEP + 0.01);
        }
        setTimeout(resolve, Math.round((0.03 + COUNT * (BEEP + GAP) + 0.1) * 1000));
      } catch (_) {
        resolve();
      }
    });
  }

  /** Озвучує попередження про вихід з повноекранного режиму: сигнал, потім фраза. */
  function speakCheatWarning() {
    const src = cheatWarningAudioSrc();
    playCheatSignal()
      .then(() => playCheatAudio(src))
      .catch(() => {
        if (src === CHEAT_WARNING_AUDIO_SRC) throw new Error("no audio");
        return playCheatAudio(CHEAT_WARNING_AUDIO_SRC);
      })
      .catch(() => speakCheatWarningTts());
  }

  /** Запасна озвучка через Web Speech API (залежить від голосів, встановлених на комп'ютері). */
  function speakCheatWarningTts() {
    try {
      const synth = window.speechSynthesis;
      if (!synth || typeof SpeechSynthesisUtterance !== "function") return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(CHEAT_WARNING_TEXT);
      const voice = pickCheatWarningVoice();
      if (voice) u.voice = voice;
      u.lang = voice ? voice.lang : "uk-UA";
      u.volume = 1;
      u.rate = 1.3;
      synth.speak(u);
    } catch (e) {
      console.error("speakCheatWarningTts", e);
    }
  }

  /* Список голосів у Chrome підвантажується асинхронно — запитуємо заздалегідь */
  try {
    window.speechSynthesis?.getVoices();
  } catch (_) {}

  async function handleLeftFullscreen() {
    if (fullscreenExitInFlight || testAnnulledByFullscreen) return;
    fullscreenExitInFlight = true;
    try {
      const res = await fetch("/report-fullscreen-exit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        console.error("report-fullscreen-exit", res.status, data);
        return;
      }
      if (data.alreadyFinished && !data.annulled) {
        teardownFullscreenAntiCheatListeners();
        return;
      }
      /* Сервер зарахував порушення (попередження або анулювання) — озвучуємо */
      speakCheatWarning();
      if (data.annulled) {
        applyAnnulledFullscreenUi();
        return;
      }
      showFinishModal("modalFullscreenWarning", true);
      try {
        await requestTestFullscreen();
      } catch (_e) {}
    } finally {
      fullscreenExitInFlight = false;
    }
  }

  function initFullscreenAntiCheat(sessionRow) {
    if (!sessionId || testAnnulledByFullscreen) return;
    fullscreenSessionRow = sessionRow && typeof sessionRow === "object" ? sessionRow : {};
    if (fullscreenSessionRow.annulled) {
      testAnnulledByFullscreen = true;
      if (els.finishBtn) els.finishBtn.disabled = true;
      stopTestTimer();
      showFinishModal("modalTestAnnulled", true);
      document.body.classList.add("test-annulled");
      clearSessionStorageForFinish();
      return;
    }
    if (isServiceTestAccount()) return;
    void beginExamFullscreen();
  }

  /** Повернення з іншої вкладки (довідкові матеріали) — знову в fullscreen */
  function setupFullscreenReturnRecovery() {
    const tryReenter = () => {
      if (!antiCheatEnabled || testAnnulledByFullscreen || isServiceTestAccount()) return;
      if (isFinishModalVisible("modalFullscreenWarning")) return;
      if (document.visibilityState !== "visible") return;
      if (!getFullscreenElementNow()) {
        void requestTestFullscreen().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", tryReenter);
    window.addEventListener("focus", tryReenter);
  }
  setupFullscreenReturnRecovery();

  /* ---------- tabs ---------- */

  function renderSubjectTabs() {
    els.subjectTabs.innerHTML = "";
    subjectsInBlock.forEach((subj) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "subject-tab" + (subj === currentSubject ? " is-active" : "");
      btn.textContent = subj;
      btn.addEventListener("click", () => {
        currentSubject = subj;
        window.currentSubject = currentSubject;
        activeNavIndex = 0;
        renderSubjectTabs();
        renderMain();
      });
      els.subjectTabs.appendChild(btn);
    });
  }

  /* ---------- main render ---------- */

  function renderMain() {
    visibleQuestions = blockQuestions.filter((q) => subjectMatchesCurrentTab(q, currentSubject));
    if (visibleQuestions.length && isEnglishSubject(visibleQuestions[0])) {
      visibleQuestions = getRenderableEnglishQuestions(visibleQuestions);
    }
    els.questionsContainer.innerHTML = "";

    if (els.topTitle) els.topTitle.textContent = "НМТ-2026";
    // Однопредметний тест — це один етап, підпис блоку не показуємо взагалі.
    if (els.blockLabel) {
      els.blockLabel.hidden = singleSubjectMode;
      if (!singleSubjectMode) els.blockLabel.textContent = `Блок ${currentBlock}`;
    }

    if (visibleQuestions.length && isEnglishSubject(visibleQuestions[0])) {
      renderEnglishTasks(visibleQuestions);
      renderQuestionNav(visibleQuestions, savedAnswers);
      setupIntersectionObserver();
      const first = document.querySelector(".q-card, .task-block");
      if (first) {
        first.classList.add("is-active-focus");
        document.querySelectorAll(".nav-btn").forEach((b, i) => b.classList.toggle("is-active", i === 0));
        activeNavIndex = 0;
      }
      applyGlobals();
      return;
    }

    const displayMap = buildDisplayAnswersMap();

    const englishSeenSharedGroups = new Set();
    visibleQuestions.forEach((q, i) => {
      const saved = displayMap[q.id];
      let cardOptions = undefined;
      if (isEnglishSubject(q)) {
        const sharedGroupKey = englishGroupKeyForSharedImage(q);
        const hasSharedImage = Boolean(q && q.image);
        const taskIndex = englishTaskIndexFromQuestionNumber(q.questionNumber);
        if (sharedGroupKey && hasSharedImage) {
          const alreadyShownInGroup = englishSeenSharedGroups.has(sharedGroupKey);
          if (!alreadyShownInGroup && taskIndex != null) {
            const taskTitle = document.createElement("h3");
            taskTitle.className = "task-title";
            taskTitle.textContent = `Task ${taskIndex}`;
            els.questionsContainer.appendChild(taskTitle);
          }
          cardOptions = { hideSharedImage: alreadyShownInGroup };
          if (!alreadyShownInGroup) englishSeenSharedGroups.add(sharedGroupKey);
        }
      }
      const card = buildQuestionCard(q, i, saved, cardOptions);
      els.questionsContainer.appendChild(card);
    });

    renderQuestionNav(visibleQuestions, savedAnswers);
    setupIntersectionObserver();
    const first = document.querySelector(".q-card");
    if (first) {
      first.classList.add("is-active-focus");
      document.querySelectorAll(".nav-btn").forEach((b, i) => b.classList.toggle("is-active", i === 0));
      activeNavIndex = 0;
    }
    applyGlobals();
  }

  /** Текст умови перед рисунком (наприклад хімія 14, 22). У 18 — два абзаци через questionAfterImage. */
  const STEM_TEXT_BEFORE_IMAGE_IDS = new Set(["chemistry_14", "chemistry_22"]);

  /** Географія: у бланку спочатку формулювання завдання, потім рисунок. */
  function geographyStemTextBeforeImage(question) {
    if (!question || String(question.image || "").trim() === "") return false;
    const id = String(question.id || "");
    if (id.startsWith("geography_")) return true;
    const subj = String(question.subject || "").trim();
    if (subj === "Географія") return true;
    return false;
  }

  /** Біологія: текст умови перед зображенням у стемі (якщо є image). */
  function biologyStemTextBeforeImage(question) {
    if (!question || String(question.image || "").trim() === "") return false;
    const id = String(question.id || "");
    if (id.startsWith("biology_")) return true;
    const subj = String(question.subject || "").trim();
    if (subj === "Біологія") return true;
    return false;
  }

  /** Хімія 18: окремий стем (innerHTML + зображення схеми), інакше chem-formatter перетворює &lt;strong&gt; на текст. */
  function appendChemistry18Stem(stem, question) {
    const wrap = document.createElement("div");
    wrap.className = "chem-18-stem question-text";

    const header = document.createElement("div");
    header.className = "chem-18-header question-header";
    header.innerHTML = question.question || "";

    const fig = document.createElement("div");
    fig.className = "chem-18-image question-image";
    const img = document.createElement("img");
    img.src = question.image || "/images/question_bank/chemistry_18.png";
    img.alt = "Схема добування речовини X";
    img.className = "chem-18-stem-img question-stem-image";
    img.loading = "lazy";
    fig.appendChild(img);

    const sub = document.createElement("div");
    sub.className = "chem-18-subtext question-subtext";
    sub.textContent = "Позначте ще один спосіб добування речовини X.";

    wrap.appendChild(header);
    wrap.appendChild(fig);
    wrap.appendChild(sub);
    stem.appendChild(wrap);
  }

  function buildQuestionCard(question, index, saved, cardOptions) {
    const hideSharedImage = cardOptions && cardOptions.hideSharedImage === true;
    const article = document.createElement("article");
    article.className = "q-card";
    article.id = `q-${question.id}`;
    article.dataset.questionId = String(question.id);
    article.dataset.navIndex = String(index);
    if (question.subject) article.dataset.subject = String(question.subject);
    if (hideSharedImage) article.classList.add("q-card--shared-task-continue");

    const head = document.createElement("div");
    head.className = "q-card__head";
    const taskNum =
      typeof question.questionNumber === "number" && Number.isFinite(question.questionNumber)
        ? question.questionNumber
        : index + 1;
    head.textContent = `Завдання ${taskNum}`;
    const showHead = !isEnglishSubject(question);

    const hasLitIntro =
      question.literatureIntroHtml && String(question.literatureIntroHtml).trim() !== "";
    const hasLitPass =
      question.literaturePassageHtml && String(question.literaturePassageHtml).trim() !== "";
    if (hasLitIntro || hasLitPass) {
      const preamble = document.createElement("div");
      preamble.className = "literature-reading-preamble";
      if (hasLitIntro) {
        const litIntro = document.createElement("div");
        litIntro.className = "literature-reading-intro";
        litIntro.innerHTML = question.literatureIntroHtml.trim();
        preamble.appendChild(litIntro);
      }
      if (hasLitPass) {
        const litPass = document.createElement("div");
        litPass.className = "literature-reading-passage";
        litPass.setAttribute("role", "region");
        litPass.setAttribute("aria-label", "Текст твору");
        litPass.innerHTML = question.literaturePassageHtml.trim();
        preamble.appendChild(litPass);
      }
      article.appendChild(preamble);
    }

    if (showHead) {
      article.appendChild(head);
    }

    const stem = document.createElement("div");
    stem.className = "q-card__stem";
    if (question.instructionHtml && String(question.instructionHtml).trim() !== "") {
      const ins = document.createElement("div");
      ins.className = "q-instruction";
      ins.innerHTML = question.instructionHtml;
      stem.appendChild(ins);
    }

    if (
      hideSharedImage &&
      isEnglishSubject(question) &&
      (englishStableTaskGroupKey(question) || question.taskGroup || question.groupKey)
    ) {
      const hint = document.createElement("p");
      hint.className = "english-shared-image-hint";
      hint.textContent =
        "Умова та зображення для цього блоку — у попередньому завданні цієї групи.";
      stem.appendChild(hint);
    }

    if (question.id === "chemistry_18") {
      appendChemistry18Stem(stem, question);
      if (question.textBody && String(question.textBody).trim() !== "") {
        const pre = document.createElement("pre");
        pre.className = "question-text-body-cloze";
        pre.textContent = question.textBody;
        stem.appendChild(pre);
      }
      article.appendChild(stem);
      article.appendChild(renderQuestionBody(question, index, saved, handleDraftChange));
      appendSaveFooter(article, question);
      return article;
    }

    const htmlStem = isHtmlQuestion(question) || ukrLanguageStemHasMarkup(question);
    const stemPartsHtml = question.questionStemUseHtml === true;
    const textEl = document.createElement("div");
    textEl.className =
      "question-text-body" +
      (htmlStem || stemPartsHtml ? " question-text-body--html" : "");
    if (htmlStem) {
      setRichText(textEl, question.question || "", true);
    } else if (stemPartsHtml) {
      textEl.innerHTML = question.question || "";
    } else if (isChemistrySubject(question)) {
      setChemistryPlainOrRich(textEl, question.question || "");
    } else if (isPhysicsSubject(question)) {
      setPhysicsPlainOrRich(textEl, question.question || "");
    } else if (isMathSubject(question)) {
      setMathPlainOrRich(textEl, question.question || "");
    } else if (isUkrLiteratureSubject(question)) {
      textEl.classList.add("question-text-body--html");
      textEl.innerHTML = ukrLiteraturePlainStemToHtml(question.question || "");
    } else {
      setRichText(textEl, question.question || "", false);
    }

    function appendPrimaryStemImage() {
      if (hideSharedImage) return;
      if (!question.image) return;
      const img = document.createElement("img");
      img.src = question.image;
      img.alt = "";
      img.className = "question-stem-image";
      img.loading = "lazy";
      stem.appendChild(img);
    }

    function appendExtraStemImages() {
      if (hideSharedImage) return;
      if (!Array.isArray(question.images) || question.images.length === 0) return;
      question.images.forEach((src) => {
        if (!src) return;
        const im = document.createElement("img");
        im.src = src;
        im.alt = "";
        im.className = "question-stem-image";
        im.loading = "lazy";
        stem.appendChild(im);
      });
    }

    const hasStemAfterImage =
      typeof question.questionAfterImage === "string" &&
      String(question.questionAfterImage).trim() !== "";
    const idStrStem = String(question.id || "");
    const qnStem = Number(question.questionNumber);
    const imgPath = String(question.image || "");
    const isHistoryV2StemThenImage =
      imgPath.includes("/hystory_2_") &&
      (normalizeSubjectToTabName(question.subject) === "Історія України" ||
        String(question.subject || "").toLowerCase() === "history") &&
      [1, 3, 16, 20].includes(qnStem);
    const textBeforeImage =
      STEM_TEXT_BEFORE_IMAGE_IDS.has(idStrStem) ||
      isHistoryV2StemThenImage ||
      geographyStemTextBeforeImage(question) ||
      biologyStemTextBeforeImage(question);

    if (hasStemAfterImage) {
      stem.appendChild(textEl);
      appendPrimaryStemImage();
      const textAfterEl = document.createElement("div");
      textAfterEl.className =
        "question-text-body" + (htmlStem || stemPartsHtml ? " question-text-body--html" : "");
      if (htmlStem) {
        setRichText(textAfterEl, question.questionAfterImage || "", true);
      } else if (stemPartsHtml) {
        textAfterEl.innerHTML = question.questionAfterImage || "";
      } else if (isChemistrySubject(question)) {
        setChemistryPlainOrRich(textAfterEl, question.questionAfterImage || "");
      } else if (isPhysicsSubject(question)) {
        setPhysicsPlainOrRich(textAfterEl, question.questionAfterImage || "");
      } else if (isMathSubject(question)) {
        setMathPlainOrRich(textAfterEl, question.questionAfterImage || "");
      } else if (isUkrLiteratureSubject(question)) {
        textAfterEl.classList.add("question-text-body--html");
        textAfterEl.innerHTML = ukrLiteraturePlainStemToHtml(question.questionAfterImage || "");
      } else {
        setRichText(textAfterEl, question.questionAfterImage || "", false);
      }
      stem.appendChild(textAfterEl);
      appendExtraStemImages();
    } else if (textBeforeImage) {
      stem.appendChild(textEl);
      appendPrimaryStemImage();
      appendExtraStemImages();
    } else {
      appendPrimaryStemImage();
      stem.appendChild(textEl);
      appendExtraStemImages();
    }

    if (question.textBody && String(question.textBody).trim() !== "") {
      const pre = document.createElement("pre");
      pre.className = "question-text-body-cloze";
      pre.textContent = question.textBody;
      stem.appendChild(pre);
    }
    article.appendChild(stem);

    const body = renderQuestionBody(question, index, saved, handleDraftChange);
    article.appendChild(body);
    appendSaveFooter(article, question);

    return article;
  }

  /**
   * Універсальний рендер тіла питання.
   * Типи з банку: single, multi_select, match, sequence, open, structured_open, cloze_matching
   * Також приймає синоніми: single_choice, matching, open_numeric
   * onChange — оновлює лише чернетку (handleDraftChange), збереження — кнопкою «Зберегти відповідь».
   */
  function renderQuestionBody(question, index, savedAnswer, onChange) {
    const wrap = document.createElement("div");
    wrap.className = "q-card__body";
    const t = canonicalType(question.type);

    if (t === "single") {
      renderSingleChoice(wrap, question, savedAnswer, onChange);
    } else if (t === "multi_select") {
      renderMultiSelect(wrap, question, savedAnswer, onChange);
    } else if (t === "match") {
      if (isEnglishSubject(question)) {
        renderMatching(wrap, question, savedAnswer, onChange);
      } else if (question.matchLayout === "drag") {
        renderMatchingDragQuestion(wrap, question, savedAnswer, onChange);
      } else if (question.matchLayout === "grid") {
        renderMatchingGridQuestion(wrap, question, savedAnswer, onChange);
      } else {
        renderMatching(wrap, question, savedAnswer, onChange);
      }
    } else if (t === "sequence") {
      renderSequence(wrap, question, savedAnswer, onChange);
    } else if (t === "open") {
      renderOpenNumeric(wrap, question, savedAnswer, onChange);
    } else if (t === "structured_open") {
      renderStructuredOpen(wrap, question, savedAnswer, onChange);
    } else if (t === "cloze_matching") {
      renderClozeMatching(wrap, question, savedAnswer, onChange);
    } else {
      const p = document.createElement("p");
      p.textContent = `Непідтриманий тип питання: ${String(question.type)}`;
      wrap.appendChild(p);
    }

    return wrap;
  }

  function canonicalType(type) {
    const x = String(type || "").toLowerCase();
    if (x === "single_choice" || x === "single") return "single";
    if (x === "multi_select") return "multi_select";
    if (x === "matching" || x === "match") return "match";
    if (x === "sequence") return "sequence";
    if (x === "open_numeric" || x === "open") return "open";
    if (x === "structured_open") return "structured_open";
    if (x === "cloze_matching") return "cloze_matching";
    return x;
  }

  function singleChoiceValue(question, optIndex) {
    const keys = question.optionKeys;
    if (Array.isArray(keys) && keys[optIndex] != null && String(keys[optIndex]).trim() !== "") {
      return keys[optIndex];
    }
    const opts = question.options;
    const text = Array.isArray(opts) && opts[optIndex] !== undefined ? opts[optIndex] : "";
    if (String(text).trim() !== "") return text;
    const imgs = question.optionImages;
    if (Array.isArray(imgs) && imgs[optIndex]) return String.fromCharCode(65 + optIndex);
    return "";
  }

  function renderSingleChoice(wrap, question, saved, onChange) {
    const opts = question.options;
    if (!Array.isArray(opts)) return;

    if (isEnglishSubject(question) && englishShouldUseDropdown(question)) {
      const row = document.createElement("div");
      row.className = "english-dropdown-row";
      const lab = document.createElement("label");
      lab.className = "english-dropdown-label";
      lab.appendChild(document.createTextNode("Оберіть варіант: "));
      const select = document.createElement("select");
      select.className = "english-answer-select cloze-select";
      select.setAttribute("aria-label", "Відповідь (варіанти А–Г)");
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "—";
      select.appendChild(empty);
      opts.forEach((optText, index) => {
        const value = singleChoiceValue(question, index);
        const opt = document.createElement("option");
        opt.value = value;
        const letter = ukrOptionMark(
          question,
          index,
          (Array.isArray(question.optionKeys) && question.optionKeys[index]) ||
            String.fromCharCode(65 + index)
        );
        const line = String(optText || "").replace(/\s+/g, " ").trim();
        opt.textContent = line.length > 100 ? `${letter}) ${line.slice(0, 95)}…` : `${letter}) ${line}`;
        select.appendChild(opt);
      });
      if (saved !== undefined && saved !== null && String(saved).trim() !== "") {
        select.value = String(saved);
      }
      select.addEventListener("change", () => onChange(question.id, select.value));
      lab.appendChild(select);
      row.appendChild(lab);
      wrap.appendChild(row);
      return;
    }

    if (isEnglishSubject(question) && question.choicePresentation === "letters_compact") {
      const row = document.createElement("div");
      row.className = "english-letter-row";
      row.setAttribute("role", "group");
      const cap = document.createElement("span");
      cap.className = "english-letter-row-caption";
      cap.textContent = "Оберіть літеру (А–З): ";
      row.appendChild(cap);
      opts.forEach((optText, index) => {
        const value = singleChoiceValue(question, index);
        const label = document.createElement("label");
        label.className = "english-letter-option";
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = `a_${question.id}`;
        radio.value = value;
        if (saved === value) radio.checked = true;
        radio.addEventListener("change", () => onChange(question.id, value));
        label.appendChild(radio);
        const mark = document.createElement("span");
        mark.className = "english-letter-mark";
        const fb =
          (Array.isArray(question.optionKeys) && question.optionKeys[index]) ||
          String(optText || "").trim() ||
          String.fromCharCode(65 + index);
        mark.textContent = ukrOptionMark(question, index, fb);
        label.appendChild(mark);
        row.appendChild(label);
      });
      wrap.appendChild(row);
      return;
    }

    const images = question.optionImages;
    const optionHtml = question.optionHtml;
    opts.forEach((optText, index) => {
      const value = singleChoiceValue(question, index);
      const hasHtml = Array.isArray(optionHtml) && optionHtml[index];
      const hasImg = Array.isArray(images) && images[index];
      /** Біологія №10, №15: варіанти лише літерами (текст на зображенні бланка). */
      const biologyEmptyLetterCells =
        ["biology_10", "biology_15"].includes(String(question.id || "")) &&
        !String(optText || "").trim() &&
        !hasHtml &&
        !hasImg;

      const label = document.createElement("label");
      label.className = biologyEmptyLetterCells ? "option biology-opt-cell" : "option";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = `a_${question.id}`;
      radio.value = value;
      if (saved === value) radio.checked = true;
      radio.addEventListener("change", () => onChange(question.id, value));
      label.appendChild(radio);
      const fallbackLatin =
        (Array.isArray(question.optionKeys) && question.optionKeys[index]) ||
        (Array.isArray(images) && images[index] ? String.fromCharCode(65 + index) : "");
      const keyLetter = ukrOptionMark(question, index, fallbackLatin);
      const mark = keyLetter
        ? biologyEmptyLetterCells
          ? keyLetter
          : `${keyLetter}) `
        : "";
      const markSpan = document.createElement("span");
      markSpan.className = "option-key-mark";
      markSpan.textContent = mark ? (biologyEmptyLetterCells ? mark : ` ${mark}`) : " ";
      label.appendChild(markSpan);

      if (hasHtml) {
        const rich = document.createElement("span");
        rich.className = "option-rich";
        rich.innerHTML = optionHtml[index];
        label.appendChild(rich);
        if (hasImg) {
          const img = document.createElement("img");
          img.src = images[index];
          img.alt = keyLetter ? `Варіант ${keyLetter}` : "";
          img.className = "option-image option-image--after-html";
          img.loading = "lazy";
          label.appendChild(img);
        }
      } else if (hasImg) {
        const span = document.createElement("span");
        span.className = "option-with-image";
        const img = document.createElement("img");
        img.src = images[index];
        img.alt = keyLetter ? `Варіант ${keyLetter}` : "";
        img.className = "option-image";
        img.loading = "lazy";
        span.appendChild(img);
        label.appendChild(span);
      } else if (isChemistrySubject(question)) {
        const span = document.createElement("span");
        setChemistryPlainOrRich(span, optText);
        label.appendChild(span);
      } else if (isPhysicsSubject(question)) {
        const span = document.createElement("span");
        setPhysicsPlainOrRich(span, optText);
        label.appendChild(span);
      } else if (isMathSubject(question)) {
        const span = document.createElement("span");
        setMathPlainOrRich(span, optText);
        label.appendChild(span);
      } else if (!biologyEmptyLetterCells || String(optText || "").trim() !== "") {
        label.appendChild(document.createTextNode(optText));
      }
      wrap.appendChild(label);
    });
  }

  function renderMatchingGridQuestion(wrap, question, savedRaw, onChange) {
    const left = question.left;
    const right = question.right;
    if (!Array.isArray(left) || !Array.isArray(right)) {
      wrap.textContent = "Некоректні дані для сітки відповідності.";
      return;
    }
    const rightKeys = Array.isArray(question.rightKeys)
      ? question.rightKeys
      : right.map((_, i) => String.fromCharCode(65 + i));
    const leftHtml = question.leftHtml;
    const rightHtml = question.rightHtml;

    let bag =
      typeof savedRaw === "object" && savedRaw !== null && !Array.isArray(savedRaw) ? { ...savedRaw } : {};

    const table = document.createElement("table");
    table.className = "match-grid-table";
    table.setAttribute("role", "grid");

    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    const c0 = document.createElement("th");
    c0.className = "match-grid-corner";
    hr.appendChild(c0);
    rightKeys.forEach((rk, ci) => {
      const th = document.createElement("th");
      th.className = "match-grid-colhead";
      th.textContent = ukrOptionMark(question, ci, String(rk));
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");

    function paintGrid() {
      tbody.querySelectorAll(".match-cell").forEach((cell) => {
        const rk = cell.dataset.rowKey;
        const ck = cell.dataset.colKey;
        cell.classList.toggle("match-cell--selected", bag[rk] === ck);
      });
    }

    function applySelection(rowKey, colKey) {
      const next = { ...bag };
      if (next[rowKey] === colKey) {
        delete next[rowKey];
      } else {
        Object.keys(next).forEach((rk) => {
          if (next[rk] === colKey) delete next[rk];
        });
        next[rowKey] = colKey;
      }
      bag = next;
      onChange(question.id, next);
      paintGrid();
    }

    left.forEach((item, ri) => {
      const rowKey =
        Array.isArray(question.leftKeys) && question.leftKeys[ri]
          ? question.leftKeys[ri]
          : item;
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.className = "match-grid-rowhead";
      const num = document.createElement("span");
      num.className = "match-grid-row-num";
      num.textContent = String(ri + 1);
      th.appendChild(num);
      const lab = document.createElement("div");
      lab.className = "match-grid-row-text";
      if (Array.isArray(leftHtml) && leftHtml[ri]) {
        lab.innerHTML = leftHtml[ri];
      } else if (isChemistrySubject(question)) {
        setChemistryPlainOrRich(lab, item);
      } else if (isPhysicsSubject(question)) {
        setPhysicsPlainOrRich(lab, item);
      } else if (isMathSubject(question)) {
        setMathPlainOrRich(lab, item);
      } else {
        lab.textContent = item;
      }
      th.appendChild(lab);
      tr.appendChild(th);

      rightKeys.forEach((rk, ci) => {
        const td = document.createElement("td");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "match-cell";
        btn.dataset.rowKey = String(rowKey);
        btn.dataset.colKey = String(rk);
        const colMark = ukrOptionMark(question, ci, String(rk));
        btn.setAttribute("aria-label", `Рядок ${ri + 1}, колонка ${colMark}`);
        btn.addEventListener("click", () => applySelection(String(rowKey), String(rk)));
        td.appendChild(btn);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    const tableWrap = document.createElement("div");
    tableWrap.className = "match-grid-table-wrap";
    tableWrap.appendChild(table);
    wrap.appendChild(tableWrap);

    const legend = document.createElement("div");
    legend.className = "match-grid-legend";
    right.forEach((txt, ri) => {
      const rk = rightKeys[ri];
      const row = document.createElement("div");
      row.className = "match-grid-legend-row";
      const k = document.createElement("span");
      k.className = "match-grid-legend-key";
      k.textContent = `${ukrOptionMark(question, ri, rk)})`;
      const t = document.createElement("span");
      t.className = "match-grid-legend-text";
      if (Array.isArray(rightHtml) && rightHtml[ri]) {
        t.innerHTML = rightHtml[ri];
      } else if (isChemistrySubject(question)) {
        setChemistryPlainOrRich(t, txt);
      } else if (isPhysicsSubject(question)) {
        setPhysicsPlainOrRich(t, txt);
      } else if (isMathSubject(question)) {
        setMathPlainOrRich(t, txt);
      } else {
        t.textContent = txt;
      }
      row.appendChild(k);
      row.appendChild(t);
      legend.appendChild(row);
    });
    wrap.appendChild(legend);

    paintGrid();
  }

  function renderMatchingDragQuestion(wrap, question, savedRaw, onChange) {
    const left = question.left;
    const right = question.right;
    if (!Array.isArray(left) || !Array.isArray(right)) {
      wrap.textContent = "Некоректні дані для відповідності.";
      return;
    }
    const rightKeys = Array.isArray(question.rightKeys)
      ? question.rightKeys
      : right.map((_, i) => String.fromCharCode(65 + i));
    const leftHtml = question.leftHtml;
    const rightHtml = question.rightHtml;

    let bag =
      typeof savedRaw === "object" && savedRaw !== null && !Array.isArray(savedRaw) ? { ...savedRaw } : {};
    let selectedBankKey = null;

    function applySelection(rowKey, colKey) {
      const rk = String(rowKey);
      const ck = String(colKey);
      const next = { ...bag };
      if (next[rk] === ck) {
        delete next[rk];
      } else {
        Object.keys(next).forEach((r) => {
          if (next[r] === ck) delete next[r];
        });
        next[rk] = ck;
      }
      bag = next;
      onChange(question.id, next);
      paint();
    }

    function clearRow(rowKey) {
      const rk = String(rowKey);
      const next = { ...bag };
      delete next[rk];
      bag = next;
      onChange(question.id, next);
      paint();
    }

    function colLetter(rk) {
      const idx = rightKeys.indexOf(String(rk));
      return ukrOptionMark(question, idx, String(rk));
    }

    function makeChip(colKey, rowKeyInSlot) {
      const rk = String(colKey);
      const ri = rightKeys.indexOf(rk);
      const text = ri >= 0 && right[ri] != null ? right[ri] : "";
      const chip = document.createElement("div");
      chip.className = "match-drag__chip";
      chip.dataset.colKey = rk;
      chip.draggable = true;
      chip.tabIndex = 0;
      chip.setAttribute("role", "button");
      chip.setAttribute("aria-label", `Варіант ${colLetter(rk)}`);
      chip.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/colKey", rk);
        e.dataTransfer.setData("text/source", rowKeyInSlot != null ? "slot" : "bank");
        if (rowKeyInSlot != null) e.dataTransfer.setData("text/rowKey", String(rowKeyInSlot));
        e.dataTransfer.effectAllowed = "move";
      });
      chip.addEventListener("click", () => {
        if (rowKeyInSlot != null) {
          clearRow(rowKeyInSlot);
          return;
        }
        selectedBankKey = selectedBankKey === rk ? null : rk;
        paint();
      });
      chip.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        chip.click();
      });
      const lab = document.createElement("span");
      lab.className = "match-drag__chip-key";
      lab.textContent = `${colLetter(rk)}.`;
      const body = document.createElement("span");
      body.className = "match-drag__chip-text";
      if (ri >= 0 && Array.isArray(rightHtml) && rightHtml[ri]) {
        body.innerHTML = rightHtml[ri];
      } else if (isChemistrySubject(question)) {
        setChemistryPlainOrRich(body, text);
      } else if (isPhysicsSubject(question)) {
        setPhysicsPlainOrRich(body, text);
      } else if (isMathSubject(question)) {
        setMathPlainOrRich(body, text);
      } else {
        body.textContent = text;
      }
      chip.appendChild(lab);
      chip.appendChild(body);
      if (rowKeyInSlot == null && selectedBankKey === rk) {
        chip.classList.add("match-drag__chip--selected");
      }
      return chip;
    }

    const layout = document.createElement("div");
    layout.className = "match-drag__layout";

    const rowsWrap = document.createElement("div");
    rowsWrap.className = "match-drag__rows-wrap";

    const bankCol = document.createElement("div");
    bankCol.className = "match-drag__bank";
    bankCol.addEventListener("dragover", (e) => e.preventDefault());
    bankCol.addEventListener("drop", (e) => {
      e.preventDefault();
      if (e.dataTransfer.getData("text/source") === "slot") {
        const rowKey = e.dataTransfer.getData("text/rowKey");
        if (rowKey) clearRow(rowKey);
      }
    });

    layout.appendChild(rowsWrap);
    layout.appendChild(bankCol);
    wrap.appendChild(layout);

    function paint() {
      rowsWrap.innerHTML = "";
      bankCol.innerHTML = "";

      const bankTitle = document.createElement("div");
      bankTitle.className = "match-drag__bank-title";
      bankTitle.textContent = "Варіанти";
      bankCol.appendChild(bankTitle);

      const used = new Set(Object.values(bag).map(String));
      rightKeys.forEach((rk) => {
        if (used.has(String(rk))) return;
        bankCol.appendChild(makeChip(rk, null));
      });
      if (selectedBankKey && used.has(String(selectedBankKey))) {
        selectedBankKey = null;
      }

      left.forEach((item, ri) => {
        const rowKey =
          Array.isArray(question.leftKeys) && question.leftKeys[ri]
            ? question.leftKeys[ri]
            : item;
        const rkStr = String(rowKey);

        const row = document.createElement("div");
        row.className = "match-drag__row";

        const leftBox = document.createElement("div");
        leftBox.className = "match-drag__left-box";
        const num = document.createElement("span");
        num.className = "match-drag__left-num";
        num.textContent = `${ri + 1}.`;
        const lab = document.createElement("div");
        lab.className = "match-drag__left-text";
        if (Array.isArray(leftHtml) && leftHtml[ri]) {
          lab.innerHTML = leftHtml[ri];
        } else if (isChemistrySubject(question)) {
          setChemistryPlainOrRich(lab, item);
        } else if (isPhysicsSubject(question)) {
          setPhysicsPlainOrRich(lab, item);
        } else if (isMathSubject(question)) {
          setMathPlainOrRich(lab, item);
        } else {
          lab.textContent = item;
        }
        leftBox.appendChild(num);
        leftBox.appendChild(lab);

        const arrow = document.createElement("div");
        arrow.className = "match-drag__arrow";
        arrow.textContent = "→";

        const drop = document.createElement("div");
        drop.className = "match-drag__drop";
        drop.dataset.rowKey = rkStr;
        drop.addEventListener("dragover", (e) => {
          e.preventDefault();
          drop.classList.add("match-drag__drop--hover");
        });
        drop.addEventListener("dragleave", () => drop.classList.remove("match-drag__drop--hover"));
        drop.addEventListener("drop", (e) => {
          e.preventDefault();
          drop.classList.remove("match-drag__drop--hover");
          const ck = e.dataTransfer.getData("text/colKey");
          if (ck) applySelection(rkStr, ck);
        });
        drop.addEventListener("click", () => {
          if (!selectedBankKey) return;
          applySelection(rkStr, selectedBankKey);
          selectedBankKey = null;
        });

        const assigned = bag[rkStr];
        if (assigned) {
          drop.appendChild(makeChip(assigned, rkStr));
        } else {
          const ph = document.createElement("span");
          ph.className = "match-drag__placeholder";
          ph.textContent = selectedBankKey ? "Натисніть, щоб призначити" : "—";
          drop.appendChild(ph);
          if (selectedBankKey) {
            drop.classList.add("match-drag__drop--tap-target");
          }
        }

        row.appendChild(leftBox);
        row.appendChild(arrow);
        row.appendChild(drop);
        rowsWrap.appendChild(row);
      });
    }

    paint();
  }

  window.renderMatchingGridQuestion = renderMatchingGridQuestion;

  function renderMultiSelect(wrap, question, savedRaw, onChange) {
    const opts = question.options;
    if (!Array.isArray(opts)) return;
    const keys = question.optionKeys;
    const box = document.createElement("div");
    box.className = "multi-select-wrap";
    const savedSet = new Set(Array.isArray(savedRaw) ? savedRaw.map((x) => String(x)) : []);

    opts.forEach((optText, index) => {
      const value =
        Array.isArray(keys) && keys[index] != null && keys[index] !== "" ? keys[index] : optText;
      const label = document.createElement("label");
      label.className = "option multi-opt";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = String(value);
      cb.checked = savedSet.has(String(value));
      cb.addEventListener("change", () => {
        const cur = new Set();
        box.querySelectorAll('input[type="checkbox"]:checked').forEach((inp) => {
          cur.add(String(inp.value));
        });
        onChange(question.id, [...cur].sort());
      });
      label.appendChild(cb);
      const fb =
        Array.isArray(keys) && keys[index] != null && keys[index] !== "" ? keys[index] : "";
      const markLetter = ukrOptionMark(question, index, fb);
      const mark = markLetter ? `${markLetter}) ` : "";
      label.appendChild(document.createTextNode(mark ? ` ${mark}` : " "));
      if (isChemistrySubject(question)) {
        const span = document.createElement("span");
        setChemistryPlainOrRich(span, optText);
        label.appendChild(span);
      } else if (isPhysicsSubject(question)) {
        const span = document.createElement("span");
        setPhysicsPlainOrRich(span, optText);
        label.appendChild(span);
      } else if (isMathSubject(question)) {
        const span = document.createElement("span");
        setMathPlainOrRich(span, optText);
        label.appendChild(span);
      } else {
        label.appendChild(document.createTextNode(optText));
      }
      box.appendChild(label);
    });
    wrap.appendChild(box);
  }

  function renderMatching(wrap, question, savedRaw, onChange) {
    const left = question.left;
    const right = question.right;
    if (!Array.isArray(left) || !Array.isArray(right)) {
      wrap.textContent = "Некоректні дані для відповідності.";
      return;
    }
    const grid = document.createElement("div");
    grid.className = "match-grid";

    left.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "match-row";
      const mapKey =
        Array.isArray(question.leftKeys) && question.leftKeys[index]
          ? question.leftKeys[index]
          : item;

      const lab = document.createElement("span");
      lab.className = "match-left-label";
      if (Array.isArray(question.leftHtml) && question.leftHtml[index]) {
        lab.innerHTML = `${question.leftHtml[index]} → `;
      } else if (isChemistrySubject(question)) {
        lab.innerHTML = `${formatChemistryPlainToHtml(item)} → `;
      } else if (isPhysicsSubject(question)) {
        lab.innerHTML = `${formatPhysicsPlainToHtml(item)} → `;
      } else {
        lab.textContent = `${item} → `;
      }

      const select = document.createElement("select");
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "— оберіть —";
      select.appendChild(empty);

      right.forEach((rItem, ri) => {
        const opt = document.createElement("option");
        const val =
          Array.isArray(question.rightKeys) && question.rightKeys[ri]
            ? question.rightKeys[ri]
            : rItem;
        opt.value = String(val);
        const displayMark = ukrOptionMark(question, ri, String(val));
        opt.textContent = `${displayMark}) ${rItem}`;
        select.appendChild(opt);
      });

      const bag = typeof savedRaw === "object" && savedRaw !== null && !Array.isArray(savedRaw) ? savedRaw : {};
      if (bag[mapKey]) select.value = String(bag[mapKey]);

      select.addEventListener("change", () => {
        const base = {};
        grid.querySelectorAll(".match-row").forEach((row, ri) => {
          const mk =
            Array.isArray(question.leftKeys) && question.leftKeys[ri]
              ? question.leftKeys[ri]
              : left[ri];
          const s = row.querySelector("select");
          if (mk != null && s && s.value) base[String(mk)] = s.value;
        });
        onChange(question.id, base);
      });

      row.appendChild(lab);
      row.appendChild(select);
      grid.appendChild(row);
    });
    wrap.appendChild(grid);
  }

  function renderSequence(wrap, question, savedRaw, onChange) {
    const items = question.sequenceItems;
    if (!Array.isArray(items) || items.length === 0) {
      wrap.textContent = "Немає елементів послідовності.";
      return;
    }
    const n = items.length;
    const saved = Array.isArray(savedRaw) ? savedRaw : [];

    for (let pos = 0; pos < n; pos++) {
      const row = document.createElement("div");
      row.className = "cloze-gap-row";
      const cap = document.createElement("span");
      cap.className = "cloze-gap-label";
      cap.textContent = `Позиція ${pos + 1}:`;

      const select = document.createElement("select");
      select.className = "cloze-select";
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "—";
      select.appendChild(empty);
      items.forEach((it, ii) => {
        const opt = document.createElement("option");
        opt.value = it.key;
        const mark = UA_OPTION_MARKS[ii] != null ? UA_OPTION_MARKS[ii] : it.key;
        opt.textContent = `${mark}) ${(it.text || "").replace(/\s+/g, " ").trim().slice(0, 80)}`;
        select.appendChild(opt);
      });
      if (saved[pos] != null && String(saved[pos]).trim() !== "") {
        select.value = String(saved[pos]);
      }
      const posIndex = pos;
      select.addEventListener("change", () => {
        const next = [];
        wrap.querySelectorAll(".cloze-gap-row select.cloze-select").forEach((s) => {
          next.push(s && s.value != null ? String(s.value) : "");
        });
        while (next.length < n) next.push("");
        onChange(question.id, next);
      });
      row.appendChild(cap);
      row.appendChild(select);
      wrap.appendChild(row);
    }
  }

  function renderOpenNumeric(wrap, question, saved, onChange) {
    const input = document.createElement("input");
    const idStr = String(question.id || "");
    /** Біологія №29–30: відповідь трьома цифрами — текстове поле (як на бланку), не number. */
    if (idStr === "biology_29" || idStr === "biology_30") {
      input.type = "text";
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.placeholder = "Введіть три цифри";
    } else {
      input.type = "number";
      input.step = "any";
      const u = question.unit != null && String(question.unit).trim() !== "" ? String(question.unit).trim() : "";
      input.placeholder = u ? `Число (${u})` : "Введіть число";
    }
    input.className = "open-answer-input";
    if (saved !== undefined && saved !== null && String(saved).trim() !== "") {
      input.value = String(saved);
    }
    input.addEventListener("change", () => {
      onChange(question.id, input.value.trim());
    });
    wrap.appendChild(input);
  }

  function renderStructuredOpen(wrap, question, savedRaw, onChange) {
    const subs = Array.isArray(question.subQuestions) ? question.subQuestions : [];
    const bag =
      typeof savedRaw === "object" && savedRaw !== null && !Array.isArray(savedRaw)
        ? { ...savedRaw }
        : {};

    function readStructuredBag() {
      const out = { ...bag };
      const rows = wrap.querySelectorAll(".structured-sub-row");
      rows.forEach((row, i) => {
        const sub = subs[i];
        if (!sub || sub.key == null) return;
        const inp = row.querySelector("input.open-answer-input");
        out[String(sub.key)] = inp ? String(inp.value).trim() : "";
      });
      return out;
    }

    subs.forEach((sub) => {
      const key = sub.key != null ? String(sub.key) : "";
      const row = document.createElement("div");
      row.className = "structured-sub-row";
      const lab = document.createElement("div");
      lab.className = "structured-sub-label";
      if (isChemistrySubject(question)) {
        setChemistryPlainOrRich(lab, sub.question || "");
      } else if (isPhysicsSubject(question)) {
        setPhysicsPlainOrRich(lab, sub.question || "");
      } else if (isMathSubject(question)) {
        setMathPlainOrRich(lab, sub.question || "");
      } else {
        lab.textContent = sub.question || "";
      }
      const input = document.createElement("input");
      input.type = "text";
      input.className = "open-answer-input";
      input.value = key && bag[key] != null ? String(bag[key]) : "";
      input.addEventListener("blur", () => {
        onChange(question.id, readStructuredBag());
      });
      row.appendChild(lab);
      row.appendChild(input);
      wrap.appendChild(row);
    });
  }

  function renderClozeMatching(wrap, question, savedRaw, onChange) {
    const keys = question.choices;
    const labels = question.choiceLabels;
    const gaps = Array.isArray(question.clozeGaps) ? question.clozeGaps : [];

    if (!Array.isArray(keys) || keys.length === 0) {
      wrap.textContent = "Немає варіантів.";
      return;
    }

    const entries =
      Array.isArray(labels) && labels.length > 0
        ? labels
        : keys.map((k) => ({ key: k, text: k }));

    function appendOptions(select) {
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "—";
      select.appendChild(empty);
      entries.forEach((entry, ei) => {
        const k = entry.key != null ? String(entry.key) : String(entry);
        const txt = entry.text != null ? String(entry.text) : k;
        const opt = document.createElement("option");
        opt.value = k;
        const mark = UA_OPTION_MARKS[ei] != null ? UA_OPTION_MARKS[ei] : k;
        const line = txt.replace(/\s+/g, " ").trim();
        opt.textContent = line.length > 90 ? `${mark}  ${line.slice(0, 85)}…` : `${mark}  ${line}`;
        select.appendChild(opt);
      });
    }

    if (gaps.length > 0) {
      gaps.forEach((gapKey) => {
        const row = document.createElement("div");
        row.className = "cloze-gap-row";
        const cap = document.createElement("span");
        cap.className = "cloze-gap-label";
        cap.textContent = `Пропуск ${gapKey}:`;
        const select = document.createElement("select");
        select.className = "cloze-select";
        appendOptions(select);
        const bag =
          typeof savedRaw === "object" && savedRaw !== null && !Array.isArray(savedRaw) ? savedRaw : {};
        if (bag[gapKey] != null && String(bag[gapKey]).trim() !== "") {
          select.value = String(bag[gapKey]);
        }
        select.addEventListener("change", () => {
          const out = {};
          const rows = wrap.querySelectorAll(".cloze-gap-row");
          gaps.forEach((g, i) => {
            const sel = rows[i] && rows[i].querySelector("select.cloze-select");
            out[String(g)] = sel && sel.value != null ? String(sel.value) : "";
          });
          onChange(question.id, out);
        });
        row.appendChild(cap);
        row.appendChild(select);
        wrap.appendChild(row);
      });
      return;
    }

    const label = document.createElement("label");
    label.className = "option cloze-select-label";
    label.textContent = "Оберіть відповідь: ";
    const select = document.createElement("select");
    select.className = "cloze-select";
    appendOptions(select);
    if (savedRaw !== undefined && savedRaw !== null && String(savedRaw).trim() !== "") {
      select.value = String(savedRaw);
    }
    select.addEventListener("change", () => onChange(question.id, select.value));
    label.appendChild(select);
    wrap.appendChild(label);
  }

  /* ---------- save ---------- */

  /* saveAnswer: лише після кнопки «Зберегти відповідь» (handleSaveAnswerClick / commitSavedAnswer). */

  /* ---------- nav ---------- */

  function renderQuestionNav(qList, answersMap) {
    els.questionNavGrid.innerHTML = "";
    const navCols = 3;
    const navRows = Math.max(1, Math.ceil(qList.length / navCols));
    els.questionNavGrid.style.setProperty("--nav-cols", String(navCols));
    els.questionNavGrid.style.setProperty("--nav-rows", String(navRows));
    qList.forEach((q, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "nav-btn";
      btn.textContent = String(i + 1);
      btn.dataset.targetId = `q-${q.id}`;
      if (i === activeNavIndex) btn.classList.add("is-active");
      if (isAnswered(q, answersMap)) btn.classList.add("is-answered");
      btn.addEventListener("click", () => {
        let el = document.getElementById(`q-${q.id}`);
        if (!el) {
          const grouped = document.querySelectorAll(".english-grouped-question[data-question-ids]");
          for (const block of grouped) {
            const ids = String(block.dataset.questionIds || "")
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean);
            if (ids.includes(String(q.id))) {
              el = block;
              break;
            }
          }
        }
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      els.questionNavGrid.appendChild(btn);
    });
  }

  window.renderQuestionNav = renderQuestionNav;

  function isAnswered(question, answersMap) {
    const value = answersMap[question.id];
    const nest = englishNestedRoot(question);
    const nestedValue =
      nest &&
      answersMap[nest.rootId] &&
      typeof answersMap[nest.rootId] === "object" &&
      !Array.isArray(answersMap[nest.rootId])
        ? answersMap[nest.rootId][nest.slot]
        : undefined;
    const actualValue = value !== undefined && value !== null ? value : nestedValue;
    if (actualValue === undefined || actualValue === null) return false;
    if (typeof actualValue === "string") return actualValue.trim() !== "";
    if (typeof actualValue === "object" && !Array.isArray(actualValue)) {
      if (
        question.type === "cloze_matching" &&
        Array.isArray(question.clozeGaps) &&
        question.clozeGaps.length > 0
      ) {
        return question.clozeGaps.every(
          (g) => actualValue[g] != null && String(actualValue[g]).trim() !== ""
        );
      }
      if (question.type === "match" && Array.isArray(question.left)) {
        if (isEnglishSubject(question)) {
          const qn = Number(question.questionNumber);
          if (Number.isFinite(qn) && actualValue[String(qn)] != null) {
            return String(actualValue[String(qn)]).trim() !== "";
          }
        }
        return question.left.every((item, i) => {
          const mapKey =
            Array.isArray(question.leftKeys) && question.leftKeys[i]
              ? question.leftKeys[i]
              : item;
          return actualValue[mapKey] != null && String(actualValue[mapKey]).trim() !== "";
        });
      }
      if (question.type === "sequence" && Array.isArray(question.sequenceItems)) {
        const n = question.sequenceItems.length;
        if (!Array.isArray(actualValue) || actualValue.length < n) return false;
        return question.sequenceItems.every(
          (_, i) => actualValue[i] != null && String(actualValue[i]).trim() !== ""
        );
      }
      if (question.type === "multi_select") {
        return Array.isArray(actualValue) && actualValue.length > 0;
      }
      if (
        question.type === "structured_open" &&
        Array.isArray(question.subQuestions) &&
        question.subQuestions.length > 0
      ) {
        return question.subQuestions.every(
          (s) =>
            s.key != null &&
            actualValue[String(s.key)] != null &&
            String(actualValue[String(s.key)]).trim() !== ""
        );
      }
      const values = Object.values(actualValue);
      return values.some((v) => String(v).trim() !== "");
    }
    if (Array.isArray(actualValue)) {
      return actualValue.length > 0 && actualValue.some((x) => String(x).trim() !== "");
    }
    return false;
  }

  /* ---------- intersection observer ---------- */

  function setupIntersectionObserver() {
    if (observer) observer.disconnect();
    const cards = document.querySelectorAll(".q-card, .task-block[data-nav-index]");
    if (cards.length === 0) return;

    observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (!visible.length) return;
        const el = visible[0].target;
        const idx = Number(el.dataset.navIndex || 0);
        if (idx !== activeNavIndex) {
          activeNavIndex = idx;
          document.querySelectorAll(".q-card").forEach((c) => c.classList.remove("is-active-focus"));
          el.classList.add("is-active-focus");
          document.querySelectorAll(".nav-btn").forEach((b, i) => {
            b.classList.toggle("is-active", i === activeNavIndex);
          });
        }
      },
      {
        root: null,
        rootMargin: "-35% 0px -35% 0px",
        threshold: [0, 0.1, 0.25, 0.5, 0.75, 1],
      }
    );

    cards.forEach((c) => observer.observe(c));
  }

  /* ---------- finish (модалки блок 1 / блок 2 / результати) ---------- */

  function isFinishModalVisible(modalId) {
    const el = document.getElementById(modalId);
    return Boolean(el && !el.classList.contains("hidden"));
  }

  function showFinishModal(id, show) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle("hidden", !show);
    const anyOpen =
      isFinishModalVisible("modalFinishBlock1") ||
      isFinishModalVisible("modalFinishBlock2") ||
      isFinishModalVisible("modalTestResults") ||
      isFinishModalVisible("modalFullscreenWarning") ||
      isFinishModalVisible("modalTestAnnulled");
    document.body.classList.toggle("test-modal-open", anyOpen);
  }

  function closeAllFinishModals() {
    [
      "modalFinishBlock1",
      "modalFinishBlock2",
      "modalTestResults",
      "modalFullscreenWarning",
      "modalTestAnnulled",
    ].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.add("hidden");
    });
    document.body.classList.remove("test-modal-open");
  }

  /** Незбережені / порожні відповіді: { "Українська мова": [3,4,5], ... } */
  function getUnansweredTasksBySubject() {
    const scorable = blockQuestions.filter((q) => !isEnglishContainerQuestion(q));
    const map = {};
    scorable.forEach((q) => {
      if (isAnswered(q, savedAnswers)) return;
      const subj = normalizeSubjectToTabName(q.subject);
      if (!subj) return;
      const n = q.questionNumber;
      if (n == null || !Number.isFinite(Number(n))) return;
      if (!map[subj]) map[subj] = [];
      map[subj].push(Number(n));
    });
    Object.keys(map).forEach((k) => {
      map[k].sort((a, b) => a - b);
    });
    return map;
  }

  function renderBlock1UnansweredList() {
    const listEl = document.getElementById("modalFinishBlock1List");
    const alertEl = document.getElementById("modalFinishBlock1Alert");
    if (!listEl || !alertEl) return;
    const map = getUnansweredTasksBySubject();
    const keys = Object.keys(map);
    if (keys.length === 0) {
      listEl.innerHTML = "";
      alertEl.classList.add("hidden");
      return;
    }
    alertEl.classList.remove("hidden");
    listEl.innerHTML = keys
      .map((subj) => {
        const nums = map[subj].join(", ");
        return `<p class="test-modal__subject-line"><strong>${escapeHtmlText(subj)}:</strong> Завдання ${escapeHtmlText(nums)}</p>`;
      })
      .join("");
  }

  function renderBlock2AnswerSummary() {
    const wrap = document.getElementById("modalFinishBlock2Summary");
    if (!wrap) return;
    const scorable = blockQuestions.filter((q) => !isEnglishContainerQuestion(q));
    const counts = {};
    scorable.forEach((q) => {
      const subj = normalizeSubjectToTabName(q.subject);
      if (!subj) return;
      if (!counts[subj]) counts[subj] = { answered: 0, total: 0 };
      counts[subj].total += 1;
      if (isAnswered(q, savedAnswers)) counts[subj].answered += 1;
    });
    let order = subjectsInBlock.filter((s) => counts[s]);
    if (order.length === 0) order = Object.keys(counts);
    const lines = order.map((subj) => {
      const c = counts[subj];
      return `<div class="test-modal__summary-line"><strong>${escapeHtmlText(subj)}:</strong> ${c.answered} / ${c.total}</div>`;
    });
    wrap.innerHTML = lines.join("");
  }

  function openModalFinishBlock1() {
    renderBlock1UnansweredList();
    showFinishModal("modalFinishBlock1", true);
  }

  function openModalFinishBlock2() {
    renderBlock2AnswerSummary();
    showFinishModal("modalFinishBlock2", true);
  }

  function renderTestResultsTable(data) {
    const tbody = document.getElementById("modalTestResultsBody");
    if (!tbody) return;
    const subjects = Array.isArray(data.subjects) ? data.subjects : [];
    const answered = data.answeredCounts || {};
    const totals = data.questionTotals || {};
    const scores = data.scores || {};
    const maxScores = data.maxScores || {};
    const rows = subjects.map((slug) => {
      const name = SUBJECT_SLUG_TO_LABEL[slug] || slug;
      const a = answered[slug] != null ? answered[slug] : 0;
      const t = totals[slug] != null ? totals[slug] : 0;
      const sc = scores[slug] != null ? scores[slug] : 0;
      const mx = maxScores[slug] != null ? maxScores[slug] : 0;
      const scoreText = Number(mx) > 0 ? `${sc} / ${mx}` : String(sc);
      return `<tr>
        <td>${escapeHtmlText(name)}</td>
        <td>${escapeHtmlText(String(a))} з ${escapeHtmlText(String(t))}</td>
        <td>${escapeHtmlText(scoreText)}</td>
      </tr>`;
    });
    tbody.innerHTML = rows.join("");
  }

  async function proceedAfterBlock1Confirm() {
    showFinishModal("modalFinishBlock1", false);

    if (isServiceTestAccount()) {
      try {
        const res = await fetch("/update-block", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, currentBlock: 2 }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
          throw new Error(data.message || "Не вдалося перейти до блоку 2");
        }
      } catch (e) {
        console.error(e);
        alert(e.message || "Помилка");
        return;
      }
      localStorage.setItem("currentBlock", "2");
      currentBlock = 2;
      timerPhase = "block2";
      await loadTestUi();
      return;
    }

    try {
      const res = await fetch("/finish-block1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) {
        throw new Error(data.message || "Не вдалося завершити перший етап");
      }
    } catch (e) {
      console.error(e);
      alert(e.message || "Помилка");
      return;
    }

    stopTestTimer();
    block1ExpiredAnnounced = false;
    els.testShell.classList.add("hidden");
    document.getElementById("breakScreen")?.classList.remove("hidden");
    bindBreakContinueIfNeeded();
  }

  async function proceedFinishSessionFromBlock2() {
    showFinishModal("modalFinishBlock2", false);
    try {
      const res = await fetch("/finish-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      const data = await res.json();
      if (!res.ok || data.success === false) throw new Error(data.message || "Помилка");
      renderTestResultsTable(data);
      showFinishModal("modalTestResults", true);
      localStorage.removeItem("currentSessionId");
      localStorage.removeItem("currentBlock");
      localStorage.removeItem(`answers_${sessionId}`);
    } catch (e) {
      console.error(e);
      alert("Не вдалося завершити тест. Спробуйте ще раз.");
    }
  }

  function bindFinishModalControls() {
    document.getElementById("modalFinishBlock1Confirm")?.addEventListener("click", async () => {
      try {
        await saveQueue;
      } catch (_) {}
      await proceedAfterBlock1Confirm();
    });
    document.getElementById("modalFinishBlock1Cancel")?.addEventListener("click", () => {
      showFinishModal("modalFinishBlock1", false);
    });

    document.getElementById("modalFinishBlock2Confirm")?.addEventListener("click", async () => {
      try {
        await saveQueue;
      } catch (_) {}
      await proceedFinishSessionFromBlock2();
    });
    document.getElementById("modalFinishBlock2Cancel")?.addEventListener("click", () => {
      showFinishModal("modalFinishBlock2", false);
    });

    document.getElementById("modalTestResultsExit")?.addEventListener("click", () => {
      closeAllFinishModals();
      window.location.href = "/index.html";
    });

    document.getElementById("modalFullscreenWarningOk")?.addEventListener("click", async () => {
      try {
        await requestTestFullscreen();
        showFinishModal("modalFullscreenWarning", false);
      } catch (_e) {
        alert(
          "Не вдалося увімкнути повноекранний режим. Дозвольте повноекранний режим у браузері або натисніть F11."
        );
      }
    });

    document.getElementById("modalTestAnnulledExit")?.addEventListener("click", () => {
      showFinishModal("modalTestAnnulled", false);
      window.location.href = "/index.html";
    });
  }

  bindFinishModalControls();
  bindImagePreview();
  bindNetworkStatusWarning();

  async function onFinishClick() {
    if (testAnnulledByFullscreen) return;
    if (isFinishModalVisible("modalFullscreenWarning")) return;
    try {
      await saveQueue;
    } catch (_) {}

    if (currentBlock === 1) {
      openModalFinishBlock1();
      return;
    }
    openModalFinishBlock2();
  }

  /* ---------- utils ---------- */

  function safeJsonParse(s) {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  }

  window.renderQuestion = function renderQuestion(question, index, savedAnswer) {
    return renderQuestionBody(question, index, savedAnswer, handleDraftChange);
  };

  const examHintHideBtn = document.getElementById("examHintHideBtn");
  if (examHintHideBtn) {
    examHintHideBtn.addEventListener("click", () => {
      const bar = document.getElementById("examHintBar");
      if (bar) bar.classList.add("hidden");
    });
  }
})();
