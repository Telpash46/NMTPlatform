/* Розбір помилок для учня: вибір тестування, бали за предметами, кожне питання з правильною відповіддю. */
(function () {
  const $ = (id) => document.getElementById(id);
  const state = {
    sessions: [],
    currentId: "",
    answers: [],
    mode: "wrong",
    subject: "",
    closed: false,
    session: null,
    scaleSlug: "",
  };
  const SCALE = window.NmtScale || null;

  function esc(s) {
    const d = document.createElement("div");
    d.textContent = s == null ? "" : String(s);
    return d.innerHTML;
  }

  function fmtDate(value) {
    if (!value) return "—";
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("uk-UA", { dateStyle: "long", timeStyle: "short" });
  }

  function fmtNum(v) {
    return (Math.round((Number(v) || 0) * 10) / 10).toLocaleString("uk-UA");
  }

  /* --- HTML з банку питань: перед вставкою прибираємо все небезпечне --- */
  const HTML_TAG_RE = /<\/?[a-z][\s\S]*?>/i;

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

  function richText(value) {
    const s = String(value ?? "");
    if (!s.trim()) return "";
    if (HTML_TAG_RE.test(s) || /&[a-z]+;|&#\d+;/i.test(s)) return sanitizeHtml(s);
    return esc(s).replace(/\n/g, "<br>");
  }

  function imgUrl(p) {
    const s = String(p || "").trim();
    if (!s) return "";
    if (/^(https?:)?\/\//i.test(s) || s.startsWith("/") || s.startsWith("data:image/")) return s;
    return "/" + s.replace(/^\.?\//, "");
  }

  function tokensOf(s) {
    return String(s ?? "")
      .split(/[\s,;]+/)
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean);
  }

  function optionList(title, list, correctAnswer, userAnswer) {
    if (!Array.isArray(list) || !list.length) return "";
    const correct = new Set(tokensOf(correctAnswer));
    const user = new Set(tokensOf(userAnswer));
    const items = list
      .map((o) => {
        const key = String(o.key || "").toUpperCase();
        const isCorrect = !!key && correct.has(key);
        const isUser = !!key && user.has(key);
        const body = o.html || o.text;
        return `<li class="opt ${isCorrect ? "correct" : ""} ${isUser ? "user" : ""}">
          <span class="opt-key">${esc(o.key || "•")}</span>
          <span class="opt-body">${body ? richText(body) : ""}${
          o.image ? `<img class="opt-img" src="${esc(imgUrl(o.image))}" alt="" loading="lazy" />` : ""
        }</span>
          ${isUser && !isCorrect ? '<span class="opt-tag">ваша відповідь</span>' : ""}
          ${isCorrect ? `<span class="opt-tag ok">${isUser ? "ваша відповідь — правильна" : "правильна"}</span>` : ""}
        </li>`;
      })
      .join("");
    return `<div class="label">${esc(title)}</div><ul class="opt-list">${items}</ul>`;
  }

  function statusOf(a) {
    return a.status === "правильно" ? "ok" : a.status === "неправильно" ? "bad" : "none";
  }

  function questionCard(a) {
    const st = statusOf(a);
    const stem = richText(a.questionHtml || a.question);
    const after = richText(a.afterHtml);
    const instruction = richText(a.instructionHtml);
    const images = (a.images || []).map((p) => `<img class="q-img" src="${esc(imgUrl(p))}" alt="" loading="lazy" />`).join("");
    const pairs =
      Array.isArray(a.matchPairs) && a.matchPairs.length
        ? `<div class="label">Розбір по пунктах</div>
           <table class="pairs"><thead><tr><th>Пункт</th><th>Ваша відповідь</th><th>Правильно</th><th></th></tr></thead><tbody>${a.matchPairs
             .map(
               (p) =>
                 `<tr><td>${esc(p.key)}</td><td>${esc(String(p.userValue ?? "—"))}</td><td>${esc(String(p.correctValue ?? "—"))}</td><td>${
                   p.correct ? '<span class="mark ok">✓</span>' : '<span class="mark bad">✕</span>'
                 }</td></tr>`
             )
             .join("")}</tbody></table>`
        : "";
    const statusText = st === "ok" ? "правильно" : st === "bad" ? "помилка" : "без відповіді";
    return `<article class="q ${st}">
      <div class="q-head">
        <span class="q-num">Завдання ${esc(String(a.questionNumber ?? "?"))}</span>
        <span class="chip">${esc(a.subject || "—")}</span>
        <span class="chip ${st === "none" ? "" : st}">${statusText}</span>
      </div>
      <div class="q-text">
        ${instruction ? `<div class="q-instruction">${instruction}</div>` : ""}
        ${stem || "—"}
        ${images ? `<div class="q-images">${images}</div>` : ""}
        ${after ? `<div>${after}</div>` : ""}
      </div>
      ${optionList("Варіанти відповіді", a.options, a.correctAnswer, a.userAnswer)}
      ${optionList("Ліва колонка", a.leftItems)}
      ${optionList("Права колонка", a.rightItems)}
      ${optionList("Елементи", a.items)}
      <div class="label">Відповіді</div>
      <div class="ans-grid">
        <div><div class="ans ${st}">Ваша відповідь: ${st === "none" ? "немає" : esc(String(a.userAnswer ?? "—"))}</div></div>
        <div><div class="ans ok">Правильна відповідь: ${esc(String(a.correctAnswer ?? "—"))}</div></div>
      </div>
      ${pairs}
    </article>`;
  }

  /* --- запити --- */
  async function api(url) {
    const res = await fetch(url, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      window.location.href = "/";
      throw new Error("redirect");
    }
    if (res.status === 403) {
      // розбір закрили — показуємо повідомлення й повертаємо на вхід
      closeReview(data && data.message);
      throw new Error("redirect");
    }
    if (!res.ok || data.success === false) throw new Error(data.message || "Помилка сервера");
    return data;
  }

  /** Розбір закрили: блокуємо сторінку, показуємо повідомлення і повертаємось на вхід. */
  function closeReview(message) {
    if (state.closed) return;
    state.closed = true;
    const overlay = $("closedOverlay");
    if (overlay) {
      const text = overlay.querySelector("p");
      if (text && message) text.textContent = String(message);
      overlay.classList.remove("hidden");
    }
    setTimeout(() => {
      window.location.href = "/";
    }, 1400);
  }

  function setStatus(text, loading) {
    const status = $("status");
    if (!status) return;
    const label = $("statusText");
    if (label) label.textContent = text || "";
    status.classList.toggle("loading", !!loading);
    status.classList.toggle("hidden", !text);
  }

  /** Поки вантажиться розбір — показуємо каркас майбутніх карток, а не порожній екран. */
  function renderSkeleton() {
    $("summaryCard").classList.add("hidden");
    $("questionList").innerHTML = Array.from({ length: 3 })
      .map(
        () => `<div class="skel-card" aria-hidden="true">
          <div class="skel-line sm"></div>
          <div class="skel-line lg"></div>
          <div class="skel-line"></div>
          <div class="skel-line"></div>
          <div class="skel-line sm"></div>
        </div>`
      )
      .join("");
    $("questionsBox").classList.add("loading");
    $("questionsBox").classList.remove("hidden");
  }

  /* --- таблиця переведення тестових балів у шкалу 100–200 --- */
  function scaleSubjects() {
    const subjects = state.session && Array.isArray(state.session.subjects) ? state.session.subjects : [];
    return subjects.filter((s) => s && s.slug && SCALE && SCALE.rowsFor(s.slug));
  }

  function scaleValue(subject) {
    if (!SCALE || !subject) return null;
    if (state.session && state.session.annulled) return null;
    return SCALE.convert(subject.slug, subject.score);
  }

  function closeScaleDrawer() {
    const side = $("scaleSide");
    if (side) side.classList.remove("open");
    const back = $("scaleBackdrop");
    if (back) back.classList.remove("open");
    document.body.classList.remove("no-scroll");
    const fab = $("scaleFab");
    if (fab && scaleSubjects().length) fab.classList.remove("hidden");
  }

  function renderScale() {
    const side = $("scaleSide");
    const fab = $("scaleFab");
    if (!side || !fab) return;
    const list = scaleSubjects();
    if (!list.length) {
      closeScaleDrawer();
      side.classList.add("hidden");
      fab.classList.add("hidden");
      return;
    }
    side.classList.remove("hidden");
    if (!side.classList.contains("open")) fab.classList.remove("hidden");

    let selected = list.find((s) => s.slug === state.scaleSlug);
    if (!selected && state.subject) selected = list.find((s) => s.name === state.subject);
    if (!selected) selected = list[0];
    state.scaleSlug = selected.slug;

    const annulled = !!(state.session && state.session.annulled);
    $("scaleYour").innerHTML = list
      .map((s) => {
        const conv = scaleValue(s);
        const out = annulled ? "—" : conv == null ? "нижче 100" : String(conv);
        return `<button type="button" class="scale-your-row ${s.slug === selected.slug ? "active" : ""}" data-scale-slug="${esc(
          s.slug
        )}">
          <span class="scale-your-name">${esc(s.name)}</span>
          <span class="scale-your-score">${fmtNum(s.score)}<span class="arrow">→</span><b>${out}</b></span>
        </button>`;
      })
      .join("");

    const rows = SCALE.rowsFor(selected.slug) || [];
    const min = SCALE.minFor(selected.slug);
    const testScore = Math.round(Number(selected.score) || 0);
    const conv = scaleValue(selected);
    const result = $("scaleResult");

    if (annulled) {
      result.className = "scale-result empty";
      result.innerHTML = `<span class="scale-result-label">Результат</span>
        <span class="scale-result-value">Тестування анульовано — бали не нараховуються.</span>`;
    } else if (conv == null) {
      result.className = "scale-result empty";
      result.innerHTML = `<span class="scale-result-label">Ваш результат</span>
        <span class="scale-result-value">${fmtNum(testScore)} тестових — нижче мінімуму (${min})</span>
        <span class="scale-result-note">Бал за шкалою 100–200 не нараховується.</span>`;
    } else {
      result.className = "scale-result";
      result.innerHTML = `<span class="scale-result-label">Ваш результат</span>
        <span class="scale-result-value">${fmtNum(testScore)}<span class="arrow">→</span>${conv}</span>
        <span class="scale-result-note">тестовий бал → шкала 100–200</span>`;
    }

    const isYou = (test) => !annulled && test === testScore;
    $("scaleTable").innerHTML = `<caption>${esc(selected.name)}</caption>
      <thead><tr><th>Тестовий бал</th><th>Бал 100–200</th></tr></thead>
      <tbody>${rows
        .map(([test, value]) => `<tr class="${isYou(test) ? "is-you" : ""}"><td>${test}</td><td>${value}</td></tr>`)
        .join("")}</tbody>`;

    $("scaleNote").textContent =
      SCALE.normalizeSlug(selected.slug) === "foreign"
        ? `Таблиця спільна для всіх іноземних мов. Мінімум для 100 балів — ${min} тестових.`
        : `Мінімум для 100 балів — ${min} тестових.`;
    $("scaleSource").href = SCALE.SOURCE_URL;
  }

  function renderSessions() {
    $("sessionCard").classList.toggle("hidden", state.sessions.length < 2);
    $("sessionList").innerHTML = state.sessions
      .map((s) => {
        const meta = [s.period, `варіант ${s.variant}`, s.className ? `${s.className} клас` : "", s.login ? `логін ${s.login}` : ""]
          .filter(Boolean)
          .join(" · ");
        const score = s.annulled ? "анульовано" : s.score != null && s.maxScore ? `${fmtNum(s.score)} з ${fmtNum(s.maxScore)} балів` : "";
        return `<button type="button" class="sess ${s.id === state.currentId ? "active" : ""}" data-sid="${esc(s.id)}">
          <span class="sess-date">${esc(fmtDate(s.finishedAt || s.startedAt))}</span>
          <span class="sess-meta">${esc(meta)}</span>
          ${score ? `<span class="sess-score">${esc(score)}</span>` : ""}
        </button>`;
      })
      .join("");
  }

  function renderSummary(session) {
    const ok = state.answers.filter((a) => statusOf(a) === "ok").length;
    const bad = state.answers.filter((a) => statusOf(a) === "bad").length;
    const none = state.answers.length - ok - bad;
    $("summaryTitle").textContent = "Результат тестування";
    $("summaryDesc").textContent = `${fmtDate(session.finishedAt)} · варіант ${session.variant}`;
    const item = (label, score, max, cls) => {
      const ratio = max > 0 ? Math.max(0, Math.min(1, score / max)) : 0;
      return `<div class="sum-item ${cls || ""}">
        <div class="sum-label">${esc(label)}</div>
        <div class="sum-value">${fmtNum(score)}<small> / ${fmtNum(max)}</small></div>
        <div class="bar"><span style="width:${Math.round(ratio * 100)}%"></span></div>
      </div>`;
    };
    const parts = [];
    if (session.maxScore) parts.push(item("Загальний бал", session.score, session.maxScore, "total"));
    (session.subjects || []).filter((s) => s.maxScore > 0).forEach((s) => parts.push(item(s.name, s.score, s.maxScore)));
    $("summaryGrid").innerHTML = parts.join("");
    $("summaryCounts").innerHTML = `
      <span class="pill ok">✓ Правильно: ${ok}</span>
      <span class="pill bad">✕ Помилок: ${bad}</span>
      <span class="pill none">— Без відповіді: ${none}</span>`;
    $("annulledNote").classList.toggle("hidden", !session.annulled);
    $("summaryCard").classList.remove("hidden");
  }

  function renderQuestions() {
    const subjects = [...new Set(state.answers.map((a) => a.subject).filter(Boolean))];
    if (state.subject && !subjects.includes(state.subject)) state.subject = "";
    $("subjectTabs").innerHTML =
      `<button type="button" data-subj="" class="${state.subject ? "" : "active"}">Усі предмети</button>` +
      subjects.map((s) => `<button type="button" data-subj="${esc(s)}" class="${s === state.subject ? "active" : ""}">${esc(s)}</button>`).join("");
    document.querySelectorAll("#modeSeg button").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.mode));
    const list = state.answers.filter(
      (a) => (!state.subject || a.subject === state.subject) && (state.mode === "all" || statusOf(a) !== "ok")
    );
    $("questionList").innerHTML = list.length
      ? list.map(questionCard).join("")
      : `<div class="card status">${state.mode === "wrong" ? "Помилок немає — усі відповіді правильні 🎉" : "Питань немає."}</div>`;
    $("questionsBox").classList.remove("loading");
    $("questionsBox").classList.remove("hidden");
  }

  async function openSession(id) {
    state.currentId = id;
    state.session = null;
    state.scaleSlug = "";
    renderScale();
    renderSessions();
    $("summaryCard").classList.add("hidden");
    renderSkeleton();
    setStatus("Завантаження розбору…", true);
    try {
      const data = await api(`/review/sessions/${encodeURIComponent(id)}`);
      if (state.currentId !== id) return; // поки вантажилось, обрали іншу сесію
      state.answers = Array.isArray(data.answers) ? data.answers : [];
      state.session = data.session || {};
      setStatus("");
      renderSummary(state.session);
      renderQuestions();
      renderScale();
    } catch (e) {
      if (e.message !== "redirect") {
        setStatus(e.message || "Не вдалося завантажити розбір.");
        $("questionsBox").classList.add("hidden");
      }
    }
  }

  async function init() {
    try {
      const data = await api("/review/sessions");
      state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
      const st = data.student || {};
      $("studentLine").textContent = [st.fullName, st.className ? `${st.className} клас` : ""].filter(Boolean).join(" · ") || "Пробний НМТ-2026";
      if (!state.sessions.length) {
        setStatus("У вас ще немає завершених тестувань.");
        return;
      }
      await openSession(state.sessions[0].id);
    } catch (e) {
      if (e.message !== "redirect") setStatus(e.message || "Не вдалося завантажити дані.");
    } finally {
      startReviewRealtime();
      startReviewPolling();
    }
  }

  /* --- розбір закрили в реальному часі --- */
  function applyGate(data) {
    if (!data || typeof data !== "object") return;
    const testingOpen = data.testingOpen === true;
    const reviewOpen = data.reviewOpen;
    if (testingOpen || reviewOpen === false) {
      closeReview(testingOpen ? "Тестування знову відкрито — розбір помилок недоступний." : "Розбір помилок закрито адміністратором.");
    }
  }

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

  let realtimeStarted = false;
  async function startReviewRealtime() {
    if (realtimeStarted) return;
    realtimeStarted = true;
    try {
      const cfg = await (await fetch("/realtime-config", { cache: "no-store" })).json();
      if (!cfg || !cfg.enabled) return;
      await loadPusherScript();
      const pusher = new window.Pusher(cfg.key, { cluster: cfg.cluster, forceTLS: true });
      const channel = pusher.subscribe(cfg.channel);
      channel.bind("review-gate", (e) => {
        if (!e || state.closed) return;
        if (e.reviewOpen === false) closeReview("Розбір помилок закрито адміністратором.");
      });
      channel.bind("exam-gate", (e) => {
        if (!e || state.closed) return;
        if (e.testingOpen === true || e.reviewOpen === false) applyGate(e);
      });
    } catch (_) {
      /* без WebSocket закриття ловить опитування нижче */
    }
  }

  let pollTimer = null;
  function startReviewPolling() {
    if (pollTimer) return;
    const check = async () => {
      if (document.hidden || state.closed) return;
      try {
        const d = await (await fetch("/exam-status", { cache: "no-store" })).json();
        if (!d || state.closed) return;
        if (d.reviewOpen === false) {
          closeReview(d.testingOpen ? "Тестування знову відкрито — розбір помилок недоступний." : "Розбір помилок закрито адміністратором.");
        }
      } catch (_) {}
    };
    pollTimer = setInterval(check, 10000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) check();
    });
  }

  $("sessionList").addEventListener("click", (e) => {
    const b = e.target.closest("[data-sid]");
    if (b && b.dataset.sid !== state.currentId) openSession(b.dataset.sid);
  });
  $("modeSeg").addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]");
    if (!b) return;
    state.mode = b.dataset.mode;
    renderQuestions();
  });
  $("subjectTabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-subj]");
    if (!b) return;
    state.subject = b.dataset.subj || "";
    renderQuestions();
    const match = state.subject ? scaleSubjects().find((s) => s.name === state.subject) : null;
    if (match && match.slug !== state.scaleSlug) {
      state.scaleSlug = match.slug;
      renderScale();
    }
  });
  $("scaleYour").addEventListener("click", (e) => {
    const b = e.target.closest("[data-scale-slug]");
    if (!b) return;
    state.scaleSlug = b.dataset.scaleSlug || "";
    renderScale();
  });
  $("scaleFab").addEventListener("click", () => {
    $("scaleSide").classList.add("open");
    $("scaleBackdrop").classList.add("open");
    $("scaleFab").classList.add("hidden");
    document.body.classList.add("no-scroll");
  });
  $("scaleClose").addEventListener("click", closeScaleDrawer);
  $("scaleBackdrop").addEventListener("click", closeScaleDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeScaleDrawer();
  });
  window.addEventListener("resize", () => {
    if (window.innerWidth >= 1120) closeScaleDrawer();
  });
  $("logoutBtn").addEventListener("click", async () => {
    try {
      await fetch("/review/logout", { method: "POST" });
    } catch (_) {}
    window.location.href = "/";
  });

  init();
})();
