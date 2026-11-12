const loginForm = document.getElementById("loginForm");
const message = document.getElementById("message");

const studentView = document.getElementById("studentView");
const adminView = document.getElementById("adminView");
const adminToggle = document.getElementById("adminToggle");
const adminLoginForm = document.getElementById("adminLoginForm");

const reviewForm = document.getElementById("reviewForm");
let examClosed = false;
/** Тестування закрите, а адміністратор увімкнув «Розбір помилок»: замість банера — форма входу в розбір. */
let reviewMode = false;

/* --- Прелоадер першого завантаження та стани кнопок --- */
const authLoader = document.getElementById("authLoader");
const authBootStart = Date.now();
let authBooted = false;

/** Ховає прелоадер і плавно показує готову форму (не раніше ніж через 420 мс — без «блимання»). */
function hideAuthLoader() {
  if (authBooted) return;
  authBooted = true;
  const wait = Math.max(0, 420 - (Date.now() - authBootStart));
  setTimeout(() => {
    document.getElementById("studentView")?.classList.remove("gate-pending");
    if (!authLoader) return;
    authLoader.classList.add("done");
    setTimeout(() => authLoader.remove(), 450);
  }, wait);
}

// Запобіжник: навіть якщо запит статусу завис, форма не має лишитися під прелоадером назавжди.
setTimeout(hideAuthLoader, 5000);

/** Прелоадер на кнопці відправлення форми. */
function setFormBusy(form, busy) {
  if (!form) return;
  const btn = form.querySelector('button[type="submit"]');
  if (!btn) return;
  btn.classList.toggle("is-loading", !!busy);
  btn.disabled = !!busy;
  form.setAttribute("aria-busy", busy ? "true" : "false");
}

/* «Тестування закрито» показуємо ЗАМІСТЬ форми учня — лише коли сервер підтвердив, що воно справді закрите. */
function setExamClosedBanner(closed, reviewOpen) {
  const wasReview = reviewMode;
  examClosed = !!closed;
  if (typeof reviewOpen === "boolean") reviewMode = reviewOpen;
  if (!examClosed) reviewMode = false;
  document.getElementById("examClosedBanner")?.classList.toggle("hidden", !examClosed || reviewMode);
  reviewForm?.classList.toggle("hidden", !reviewMode);
  loginForm.classList.toggle("hidden", examClosed);
  if (examClosed && !isAdminView() && wasReview !== reviewMode) message.textContent = "";
  // у розборі номер комп'ютера не потрібен (учень може дивитися з дому); поза ним — потрібен, як і раніше
  if (reviewMode) pcModal?.classList.add("hidden");
  else if (wasReview && !isAdminView() && !getComputerNumber()) openPcModal();
}

async function refreshExamStatus() {
  try {
    const r = await fetch("/exam-status", { cache: "no-store" });
    if (!r.ok) return; // помилка сервера — не стверджуємо, що закрито
    const d = await r.json();
    if (d && typeof d.testingOpen === "boolean") setExamClosedBanner(!d.testingOpen, !!d.reviewOpen);
  } catch (_) {
    /* ігноруємо — форма лишається активною */
  } finally {
    hideAuthLoader();
  }
}

/* --- Окрема форма входу для адміністраторів (за додатковою кнопкою) --- */
function isAdminView() {
  return !!adminView && !adminView.classList.contains("hidden");
}

function showAdminView(on) {
  adminView.classList.toggle("hidden", !on);
  studentView.classList.toggle("hidden", on);
  adminToggle.textContent = on ? "← Вхід для учнів" : "Вхід для адміністратора";
  message.textContent = "";
  if (on) {
    initGoogleLogin();
    pcModal?.classList.add("hidden"); // адміну номер комп'ютера не потрібен
    setTimeout(() => document.getElementById("adminUsername").focus(), 50);
  } else if (!getComputerNumber() && !reviewMode) {
    openPcModal();
  }
}

/* --- Вхід у розбір помилок (тестування закрите, розбір увімкнено адміністратором) --- */
reviewForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  message.textContent = "";
  const username = document.getElementById("reviewUsername").value.trim();
  const password = document.getElementById("reviewPassword").value;
  setFormBusy(reviewForm, true);
  try {
    const response = await fetch("/review/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.success) {
      window.location.href = "/review.html";
      return;
    }
    message.textContent = data.message || "Невірний логін або пароль";
    if (data.code === "closed") refreshExamStatus(); // розбір тим часом вимкнули
  } catch (error) {
    console.error("Помилка входу в розбір:", error);
    message.textContent = "Не вдалося виконати вхід";
  } finally {
    setFormBusy(reviewForm, false);
  }
});

adminToggle?.addEventListener("click", () => showAdminView(!isAdminView()));
document.getElementById("pcAdmin")?.addEventListener("click", () => showAdminView(true));

adminLoginForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  message.textContent = "";
  const username = document.getElementById("adminUsername").value.trim();
  const password = document.getElementById("adminPassword").value;
  setFormBusy(adminLoginForm, true);
  try {
    const response = await fetch("/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json();
    const role = String(data.user?.role || "student").trim().toLowerCase();
    if (data.success && role !== "student") {
      clearOldTestSession();
      localStorage.setItem("user", JSON.stringify(data.user));
      // окремий запис для адмінки: учнівський вхід у цьому ж браузері його не перезапише
      localStorage.setItem("adminUser", JSON.stringify(data.user));
      window.location.href = "/admin";
    } else if (data.success) {
      message.textContent = "Ця форма лише для адміністраторів. Учні входять через основну форму.";
    } else if (response.status === 403) {
      // 403 отримують лише учнівські акаунти (тестування закрите / ПК заблоковано)
      message.textContent = "Ця форма лише для адміністраторів.";
    } else {
      message.textContent = data.message || "Невірний логін або пароль";
    }
  } catch (error) {
    console.error("Помилка логіну:", error);
    message.textContent = "Не вдалося виконати вхід";
  } finally {
    setFormBusy(adminLoginForm, false);
  }
});

/* --- Вхід адміністратора через Google (кнопка є, лише коли сервер має GOOGLE_CLIENT_ID) --- */
let googleLoginStarted = false;

function loadGoogleScript() {
  return new Promise((resolve, reject) => {
    if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Не вдалося завантажити вхід Google"));
    document.head.appendChild(s);
  });
}

async function onGoogleCredential(resp) {
  message.textContent = "";
  try {
    const response = await fetch("/login/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: resp && resp.credential }),
    });
    const data = await response.json();
    if (data.success && data.user) {
      clearOldTestSession();
      localStorage.setItem("user", JSON.stringify(data.user));
      localStorage.setItem("adminUser", JSON.stringify(data.user));
      window.location.href = "/admin";
    } else {
      message.textContent = data.message || "Не вдалося увійти через Google";
    }
  } catch (error) {
    console.error("Помилка входу через Google:", error);
    message.textContent = "Не вдалося виконати вхід через Google";
  }
}

async function initGoogleLogin() {
  if (googleLoginStarted) return;
  googleLoginStarted = true;
  const block = document.getElementById("googleLoginBlock");
  const holder = document.getElementById("googleLoginBtn");
  if (!block || !holder) return;
  try {
    const cfg = await (await fetch("/auth/google-config", { cache: "no-store" })).json();
    if (!cfg || !cfg.enabled || !cfg.clientId) return; // не налаштовано — кнопки немає
    await loadGoogleScript();
    window.google.accounts.id.initialize({ client_id: cfg.clientId, callback: onGoogleCredential, ux_mode: "popup" });
    block.classList.remove("hidden");
    window.google.accounts.id.renderButton(holder, {
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "pill",
      locale: "uk",
      width: Math.min(360, Math.max(220, holder.clientWidth || 300)),
    });
  } catch (e) {
    console.error("Google login:", e);
    block.classList.add("hidden");
    googleLoginStarted = false; // дозволяємо повторну спробу при наступному відкритті форми
  }
}

document.addEventListener("DOMContentLoaded", () => {
  refreshExamStatus();
  // статус може змінитися, поки сторінка відкрита — перевіряємо періодично й при поверненні на вкладку
  setInterval(() => {
    if (!document.hidden) refreshExamStatus();
  }, 10000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshExamStatus();
  });
});

function clearOldTestSession() {
  localStorage.removeItem("currentSessionId");
  localStorage.removeItem("currentBlock");

  Object.keys(localStorage).forEach((key) => {
    if (key.startsWith("answers_")) {
      localStorage.removeItem(key);
    }
  });
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();

  message.textContent = "";

  const username = document.getElementById("username").value.trim();
  const password = document.getElementById("password").value;

  const computerNumber = getComputerNumber();
  if (!computerNumber && username.toLowerCase() !== "admin") {
    openPcModal();
    return;
  }

  setFormBusy(loginForm, true);
  try {
    const response = await fetch("/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        username,
        password,
        computerNumber,
        deviceId: getDeviceId()
      })
    });

    const data = await response.json();

    if (data.success) {
      clearOldTestSession();
      localStorage.setItem("user", JSON.stringify(data.user));
      const role = String(data.user?.role || "student").trim().toLowerCase();
      if (role !== "student") localStorage.setItem("adminUser", JSON.stringify(data.user));
      window.location.href = role !== "student" ? "/admin" : "/test.html";
    } else {
      message.textContent = data.message || "Невірний логін або пароль";
    }
  } catch (error) {
    console.error("Помилка логіну:", error);
    message.textContent = "Не вдалося виконати вхід";
  } finally {
    setFormBusy(loginForm, false);
  }
});
/* ===== Номер комп'ютера (запам'ятовується в localStorage) =====
   Змінити номер на екрані входу не можна. Адмін може скинути або змінити його віддалено (WebSocket). */
const PC_KEY = "nmt-computer";
const pcModal = document.getElementById("computerModal");
const pcInput = document.getElementById("pcInput");
const pcError = document.getElementById("pcError");
const pcSave = document.getElementById("pcSave");
const pcBadge = document.getElementById("pcBadge");
const pcBlocked = document.getElementById("computerBlocked");

function getComputerNumber() {
  try {
    return localStorage.getItem(PC_KEY) || "";
  } catch (_) {
    return "";
  }
}

/** Постійний ідентифікатор цього браузера: за ним сервер упізнає той самий ПК, коли номер змінюється. */
function getDeviceId() {
  try {
    let id = localStorage.getItem("nmt-device") || "";
    if (!id) {
      id =
        window.crypto && crypto.randomUUID
          ? crypto.randomUUID()
          : "d-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
      localStorage.setItem("nmt-device", id);
    }
    return id;
  } catch (_) {
    return "";
  }
}

function normalizePc(v) {
  const s = String(v || "").trim().replace(/\s+/g, "").toUpperCase().slice(0, 12);
  return /^[0-9A-ZА-ЯІЇЄҐ-]{1,12}$/.test(s) ? s : "";
}

function showPcBlocked(on) {
  pcBlocked?.classList.toggle("hidden", !on);
}

function updatePcBadge() {
  const n = getComputerNumber();
  if (!pcBadge) return;
  pcBadge.textContent = n ? `🖥️ ПК № ${n}` : "";
  pcBadge.classList.toggle("hidden", !n);
}

async function registerComputerOnServer(number) {
  try {
    const r = await fetch("/computer/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number, page: "login", deviceId: getDeviceId() }),
    });
    const d = await r.json();
    showPcBlocked(!!(d && d.blocked));
    return d;
  } catch (_) {
    return null; // без зв'язку — номер все одно збережений локально
  }
}

function openPcModal() {
  if (!pcModal) return;
  pcError.textContent = "";
  pcInput.value = "";
  pcModal.classList.remove("hidden");
  setTimeout(() => pcInput.focus(), 50);
}

async function savePcNumber() {
  const n = normalizePc(pcInput.value);
  if (!n) {
    pcError.textContent = "Введіть номер: цифри або літери, до 12 символів.";
    return;
  }
  pcSave.disabled = true;
  try {
    localStorage.setItem(PC_KEY, n);
  } catch (_) {
    pcError.textContent = "Браузер не дозволяє зберегти номер. Вимкніть приватний режим.";
    pcSave.disabled = false;
    return;
  }
  pcModal.classList.add("hidden");
  pcSave.disabled = false;
  updatePcBadge();
  await registerComputerOnServer(n);
  startPcRealtime();
}

pcSave?.addEventListener("click", savePcNumber);
pcInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    savePcNumber();
  }
});

/* --- WebSocket: присутність на зв'язку + команди від адміна --- */
let pcPusher = null;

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

let pcRealtimeSeq = 0;
async function startPcRealtime() {
  // Захист від подвійного підключення: нова спроба скасовує попередню, що ще вантажиться.
  const seq = ++pcRealtimeSeq;
  const number = getComputerNumber();
  try {
    if (pcPusher) {
      pcPusher.disconnect();
      pcPusher = null;
    }
    const cfg = await (await fetch("/realtime-config", { cache: "no-store" })).json();
    if (seq !== pcRealtimeSeq || !cfg || !cfg.enabled) return;
    await loadPusherScript();
    if (seq !== pcRealtimeSeq) return;
    pcPusher = new window.Pusher(cfg.key, {
      cluster: cfg.cluster,
      forceTLS: true,
      authEndpoint: "/realtime/auth",
      auth: { params: { number, page: "login" } },
    });
    // присутність: адмінка миттєво бачить, що комп'ютер на зв'язку (лише якщо номер уже є)
    if (number) pcPusher.subscribe("presence-pc");
    const ch = pcPusher.subscribe(cfg.channel);
    ch.bind("pc-block", (e) => {
      if (e && e.number === getComputerNumber()) showPcBlocked(!!e.blocked);
    });
    ch.bind("exam-gate", (e) => {
      if (e && typeof e.testingOpen === "boolean") setExamClosedBanner(!e.testingOpen, e.reviewOpen === true);
    });
    ch.bind("review-gate", (e) => {
      if (!e || typeof e.reviewOpen !== "boolean") return;
      // розбір доступний лише коли тестування закрите
      if (e.reviewOpen) setExamClosedBanner(true, true);
      else setExamClosedBanner(examClosed, false);
    });
    ch.bind("pc-reset", (e) => {
      if (e && e.number === getComputerNumber()) {
        try {
          localStorage.removeItem(PC_KEY);
        } catch (_) {}
        updatePcBadge();
        openPcModal(); // адмін попросив ввести номер заново
      }
    });
    ch.bind("pc-set", (e) => {
      if (e && e.from === getComputerNumber() && e.to) {
        try {
          localStorage.setItem(PC_KEY, String(e.to));
        } catch (_) {}
        updatePcBadge();
        startPcRealtime(); // перепідключаємось уже з новим номером
      }
    });
  } catch (_) {
    /* без WebSocket просто працює вхід */
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const n = getComputerNumber();
  if (!n) {
    // номера ще немає — обов'язково запитуємо, але спершу з'ясовуємо, чи не відкрито розбір помилок
    refreshExamStatus().finally(() => {
      if (!reviewMode && !isAdminView() && !getComputerNumber()) openPcModal();
      startPcRealtime();
    });
  } else {
    updatePcBadge();
    registerComputerOnServer(n);
    startPcRealtime();
  }
});
