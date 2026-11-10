const loginForm = document.getElementById("loginForm");
const message = document.getElementById("message");

document.addEventListener("DOMContentLoaded", async () => {
  try {
    const r = await fetch("/exam-status");
    const d = await r.json();
    if (d && d.testingOpen === false) {
      const banner = document.getElementById("examClosedBanner");
      if (banner) {
        banner.textContent = "Тестування зараз закрито";
        banner.classList.remove("hidden");
      }
    }
  } catch (_) {
    /* ігноруємо — форма лишається активною */
  }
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
  const variant = document.getElementById("testVariant").value;

  const computerNumber = getComputerNumber();
  if (!computerNumber && username.toLowerCase() !== "admin") {
    openPcModal(false);
    return;
  }

  try {
    const response = await fetch("/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        username,
        password,
        variant: variant === "2" ? 2 : 1,
        computerNumber
      })
    });

    const data = await response.json();

    if (data.success) {
      clearOldTestSession();
      localStorage.setItem("user", JSON.stringify(data.user));
      const role = String(data.user?.role || "student").trim().toLowerCase();
      window.location.href = role !== "student" ? "/admin" : "/test.html";
    } else {
      message.textContent = data.message || "Невірний логін або пароль";
    }
  } catch (error) {
    console.error("Помилка логіну:", error);
    message.textContent = "Не вдалося виконати вхід";
  }
});
/* ===== Номер комп'ютера (запам'ятовується в localStorage) ===== */
const PC_KEY = "nmt-computer";
const pcModal = document.getElementById("computerModal");
const pcInput = document.getElementById("pcInput");
const pcError = document.getElementById("pcError");
const pcSave = document.getElementById("pcSave");
const pcCancel = document.getElementById("pcCancel");
const pcBadge = document.getElementById("pcBadge");
const pcBlocked = document.getElementById("computerBlocked");

function getComputerNumber() {
  try {
    return localStorage.getItem(PC_KEY) || "";
  } catch (_) {
    return "";
  }
}

function normalizePc(v) {
  const s = String(v || "").trim().replace(/\s+/g, "").toUpperCase().slice(0, 12);
  return /^[0-9A-ZА-ЯІЇЄҐ-]{1,12}$/.test(s) ? s : "";
}

function showPcBlocked() {
  pcBlocked?.classList.remove("hidden");
}

function updatePcBadge() {
  const n = getComputerNumber();
  if (!pcBadge) return;
  pcBadge.textContent = n ? `🖥️ ПК № ${n} · змінити` : "";
  pcBadge.classList.toggle("hidden", !n);
}

async function registerComputerOnServer(number) {
  try {
    const r = await fetch("/computer/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number, page: "login" }),
    });
    const d = await r.json();
    if (d && d.blocked) showPcBlocked();
    else pcBlocked?.classList.add("hidden");
    return d;
  } catch (_) {
    return null; // без зв'язку — номер все одно збережений локально
  }
}

function openPcModal(canCancel) {
  if (!pcModal) return;
  pcError.textContent = "";
  pcInput.value = getComputerNumber();
  pcCancel.classList.toggle("hidden", !canCancel);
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
  await registerComputerOnServer(n);
  pcSave.disabled = false;
  pcModal.classList.add("hidden");
  updatePcBadge();
}

pcSave?.addEventListener("click", savePcNumber);
pcInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    savePcNumber();
  }
});
pcCancel?.addEventListener("click", () => pcModal.classList.add("hidden"));
pcBadge?.addEventListener("click", () => openPcModal(true));

document.addEventListener("DOMContentLoaded", () => {
  const n = getComputerNumber();
  if (!n) {
    openPcModal(false); // номера ще немає — обов'язково запитуємо
  } else {
    updatePcBadge();
    registerComputerOnServer(n);
  }
});

// Сигнал «комп'ютер на зв'язку» + перевірка блокування
setInterval(async () => {
  const n = getComputerNumber();
  if (!n || document.hidden) return;
  try {
    const r = await fetch("/computer/ping", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number: n, page: "login" }),
    });
    const d = await r.json();
    if (d && d.blocked) showPcBlocked();
    else pcBlocked?.classList.add("hidden");
  } catch (_) {}
}, 30000);
