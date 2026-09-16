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

  try {
    const response = await fetch("/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        username,
        password,
        variant: variant === "2" ? 2 : 1
      })
    });

    const data = await response.json();

    if (data.success) {
      clearOldTestSession();
      localStorage.setItem("user", JSON.stringify(data.user));
      const role = String(data.user?.role || "student").trim().toLowerCase();
      window.location.href = role !== "student" ? "/admin.html" : "/test.html";
    } else {
      message.textContent = data.message || "Невірний логін або пароль";
    }
  } catch (error) {
    console.error("Помилка логіну:", error);
    message.textContent = "Не вдалося виконати вхід";
  }
});