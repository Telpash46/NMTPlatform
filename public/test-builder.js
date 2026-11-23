/* Адмінка: розділ «Створення тестів» — варіанти тестів і питання, створені вручну. */
(function () {
  "use strict";

  const section = document.getElementById("section-test-builder");
  if (!section) return;

  const UA_MARKS = ["А", "Б", "В", "Г", "Д", "Е", "Є", "Ж", "З"];
  const EN_MARKS = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
  const MAX_ROWS = UA_MARKS.length;
  const REQUIRED_SUBJECTS = ["ukr_language", "math", "history"];

  /** Типи, які можна створити з нуля. Решта (з копій бланків) редагуються, якщо для них є форма. */
  const TYPES = [
    { id: "single_choice", name: "Один варіант", hint: "одна правильна відповідь" },
    { id: "multi_select", name: "Кілька варіантів", hint: "декілька правильних" },
    { id: "open_numeric", name: "Число", hint: "відповідь вводять вручну" },
    { id: "matching", name: "Відповідність", hint: "пари 1–А, 2–Б…" },
    { id: "sequence", name: "Послідовність", hint: "розставити по порядку" },
    { id: "structured_open", name: "Підпитання", hint: "кілька коротких відповідей" },
  ];
  const TYPE_NAMES = {
    single_choice: "Один варіант",
    multi_select: "Кілька варіантів",
    open_numeric: "Число",
    number: "Число",
    matching: "Відповідність",
    sequence: "Послідовність",
    structured_open: "Підпитання",
    cloze_matching: "Текст із пропусками",
  };

  const state = {
    loaded: false,
    variants: [],
    subjects: [],
    studentVariant: 1,
    openVariant: null,
    subject: null,
    questions: [],
    editable: false,
    importDrafts: [],
    importMeta: null,
  };

  const els = {
    grid: document.getElementById("tbVariants"),
    newBtn: document.getElementById("tbNewVariant"),
    panel: document.getElementById("tbPanel"),
    panelTitle: document.getElementById("tbPanelTitle"),
    panelDesc: document.getElementById("tbPanelDesc"),
    panelNote: document.getElementById("tbPanelNote"),
    subjects: document.getElementById("tbSubjects"),
    importBtn: document.getElementById("tbImportDoc"),
    importFile: document.getElementById("tbImportFile"),
    addBtn: document.getElementById("tbAddQuestion"),
    list: document.getElementById("tbQuestions"),
    variantOverlay: document.getElementById("tbVariantOverlay"),
    importOverlay: document.getElementById("tbImportOverlay"),
    editorOverlay: document.getElementById("tbEditorOverlay"),
  };

  /* ---------- утиліти ---------- */
  function h(tag, props, children) {
    const el = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else if (k === "checked" || k === "disabled" || k === "selected") el[k] = !!v;
      else el.setAttribute(k, v === true ? "" : String(v));
    });
    (Array.isArray(children) ? children : children != null ? [children] : []).forEach((c) => {
      if (c == null || c === false) return;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return el;
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      /* не JSON */
    }
    if (!res.ok || !data || data.success === false) {
      throw new Error((data && data.message) || "Помилка сервера (" + res.status + ")");
    }
    return data;
  }

  /** Завантаження зображення на сервер; однакові файли (за хешем) сервер не дублює. */
  async function uploadImage(file) {
    if (!file) throw new Error("Файл не вибрано");
    if (file.size > 4 * 1024 * 1024) throw new Error("Файл завеликий (максимум 4 МБ)");
    const res = await fetch("/admin/test-builder/images", {
      method: "POST",
      headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name || "") },
      body: file,
    });
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      /* не JSON */
    }
    if (!res.ok || !data || data.success === false) {
      throw new Error((data && data.message) || "Помилка завантаження (" + res.status + ")");
    }
    return data;
  }

  /** Завантаження документа як сирих байтів (такий самий підхід, як для зображень). */
  async function parseDocument(file) {
    if (!file) throw new Error("Файл не вибрано");
    if (file.size > 4 * 1024 * 1024) throw new Error("Файл завеликий (максимум 4 МБ)");
    const res = await fetch("/admin/test-builder/import/parse", {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-File-Name": encodeURIComponent(file.name || ""),
        "X-Variant": String(state.openVariant || ""),
        "X-Subject": encodeURIComponent(state.subject || ""),
        "X-Use-AI": "true",
      },
      body: file,
      cache: "no-store",
    });
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      /* не JSON */
    }
    if (!res.ok || !data || data.success === false) {
      const serverMessage = data && data.message ? data.message : "";
      throw new Error(
        serverMessage ||
          (res.status === 500
            ? "Сервер не впорався з розбором файлу. Спробуйте ще раз або збережіть документ як DOCX."
            : "Помилка розбору файлу (" + res.status + ")")
      );
    }
    return data;
  }

  /** Поле «посилання» + кнопка завантаження + мініатюра. obj[key] зберігає адресу зображення. */
  function imageInput(obj, key, placeholder) {
    const input = bound("input", { type: "text", class: "tb-input", placeholder }, obj, key);
    const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", style: "display:none" });
    const status = h("span", { class: "tb-hint" });
    const preview = h("img", { class: "tb-img-preview", alt: "", style: "max-height:80px;max-width:160px;display:none;margin-top:6px;border:1px solid #ccc;border-radius:4px" });
    const refresh = () => {
      const v = String(obj[key] || "").trim();
      preview.style.display = v ? "block" : "none";
      if (v) preview.src = v;
    };
    input.addEventListener("change", refresh);
    const btn = h("button", { type: "button", class: "btn-admin small secondary", text: "Завантажити файл" });
    const clear = h("button", {
      type: "button",
      class: "btn-admin small secondary",
      text: "Прибрати",
      onclick: () => {
        obj[key] = "";
        input.value = "";
        status.textContent = "";
        refresh();
      },
    });
    btn.addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      file.value = "";
      if (!f) return;
      btn.disabled = true;
      status.textContent = "Завантаження…";
      try {
        const r = await uploadImage(f);
        obj[key] = r.url;
        input.value = r.url;
        status.textContent = r.reused ? "Таке зображення вже було — використано наявне" : "Завантажено";
        refresh();
      } catch (err) {
        status.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    });
    refresh();
    return h("div", { class: "tb-image-input" }, [
      h("div", { style: "display:flex;gap:6px;align-items:center;flex-wrap:wrap" }, [input, btn, clear, file]),
      status,
      preview,
    ]);
  }

  function plain(text) {
    return String(text || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;| /g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function cut(text, n) {
    const s = String(text || "");
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }

  function marksFor(subject) {
    return subject === "english" ? EN_MARKS : UA_MARKS;
  }

  function subjectName(slug) {
    const s = state.subjects.find((x) => x.slug === slug);
    return s ? s.name : slug;
  }

  function variantByNumber(n) {
    return state.variants.find((v) => v.number === n) || null;
  }

  function variantLabel(v) {
    return "Варіант " + v.number + (v.title ? " · " + v.title : "");
  }

  function missingRequired(v) {
    if (v.singleSubjectMode) {
      return (v.counts && v.counts[v.singleSubject] > 0) ? [] : [v.singleSubject];
    }
    return REQUIRED_SUBJECTS.filter((s) => !(v.counts && v.counts[s] > 0));
  }

  function notifyVariantsChanged() {
    if (typeof window.refreshStudentVariantOptions === "function") window.refreshStudentVariantOptions();
  }

  /* ---------- варіанти ---------- */
  async function loadVariants() {
    const data = await api("GET", "/admin/test-builder/variants");
    state.variants = data.variants || [];
    state.subjects = data.subjects || [];
    state.studentVariant = data.studentVariant;
    state.loaded = true;
    renderVariants();
  }

  function renderVariants() {
    els.grid.textContent = "";
    state.variants.forEach((v) => {
      const missing = v.builtin ? [] : missingRequired(v);
      const badges = h("div", { class: "tb-badges" }, [
        h("span", { class: "tb-badge", text: v.total + " питань" }),
        v.singleSubjectMode
          ? h("span", {
              class: "tb-badge accent",
              text: "1 предмет: " + (v.singleSubjectName || subjectName(v.singleSubject)),
            })
          : null,
        h("span", { class: "tb-badge", text: (v.timerMinutes || 120) + " хв" }),
        v.builtin ? h("span", { class: "tb-badge", text: "вбудований" }) : null,
        v.isStudentVariant ? h("span", { class: "tb-badge accent", text: "зараз для учнів" }) : null,
        v.builtin
          ? null
          : missing.length === 0
            ? h("span", { class: "tb-badge ok", text: "готовий" })
            : h("span", { class: "tb-badge warn", text: "не готовий" }),
      ]);

      const actions = h("div", { class: "tb-variant-actions" }, [
        h("button", {
          type: "button",
          class: "btn-admin small",
          text: v.builtin ? "Переглянути" : "Відкрити",
          onclick: () => openVariant(v.number),
        }),
        h("button", {
          type: "button",
          class: "btn-admin small secondary",
          text: "Копіювати",
          onclick: () => openVariantDialog({ copyFrom: v.number }),
        }),
        v.builtin
          ? null
          : h("button", {
              type: "button",
              class: "btn-admin small secondary",
              text: "Налаштування",
              onclick: () => openVariantDialog({ edit: v }),
            }),
        v.builtin || v.isStudentVariant
          ? null
          : h("button", {
              type: "button",
              class: "btn-admin small secondary",
              text: "Для учнів",
              title: "Зробити цей варіант варіантом для учнів",
              disabled: missing.length > 0,
              onclick: () => assignToStudents(v),
            }),
        v.builtin
          ? null
          : h("button", {
              type: "button",
              class: "btn-admin small danger",
              text: "Видалити",
              onclick: () => deleteVariant(v),
            }),
      ]);

      els.grid.appendChild(
        h(
          "div",
          {
            class:
              "tb-variant" + (v.builtin ? " is-builtin" : "") + (state.openVariant === v.number ? " is-open" : ""),
          },
          [
            h("div", { class: "tb-variant-top" }, [
              h("div", { class: "tb-variant-num", text: String(v.number) }),
              h("div", {}, [
                h("div", { class: "tb-variant-name", text: v.title || "Варіант " + v.number }),
                v.description ? h("div", { class: "tb-variant-sub", text: v.description }) : null,
              ]),
            ]),
            badges,
            actions,
          ]
        )
      );
    });
  }

  async function assignToStudents(v) {
    if (!window.confirm("Зробити «" + variantLabel(v) + "» варіантом для учнів? Нові сесії почнуться в ньому.")) return;
    try {
      await api("POST", "/admin/exam-settings", { variant: v.number });
      await loadVariants();
      if (typeof window.loadExamGate === "function") window.loadExamGate();
      notifyVariantsChanged();
    } catch (e) {
      window.alert(e.message);
    }
  }

  async function deleteVariant(v) {
    const msg =
      "Видалити «" + variantLabel(v) + "» разом з усіма його питаннями (" + v.total + ")? Цю дію не можна скасувати.";
    if (!window.confirm(msg)) return;
    try {
      await api("DELETE", "/admin/test-builder/variants/" + v.number);
      if (state.openVariant === v.number) closePanel();
      await loadVariants();
      notifyVariantsChanged();
    } catch (e) {
      window.alert(e.message);
    }
  }

  /* ---------- діалог: новий варіант / назва ---------- */
  function openVariantDialog(opts) {
    const edit = opts && opts.edit ? opts.edit : null;
    const copyFrom = opts && opts.copyFrom != null ? opts.copyFrom : "";
    const enableMode = !!(opts && opts.enableMode);
    const overlay = els.variantOverlay;
    overlay.textContent = "";

    const title = h("input", {
      type: "text",
      class: "tb-input",
      maxlength: "120",
      placeholder: "Наприклад: Пробний НМТ, грудень",
      value: edit ? edit.title : "",
    });
    const desc = h("textarea", { class: "tb-textarea", maxlength: "500", placeholder: "Необов'язково" });
    desc.value = edit ? edit.description || "" : "";
    const copy = h("select", { class: "tb-select" }, [
      h("option", { value: "", text: "Порожній варіант" }),
      ...state.variants.map((v) =>
        h("option", {
          value: String(v.number),
          text: "Копія: " + variantLabel(v) + " (" + v.total + " питань)",
          selected: String(v.number) === String(copyFrom),
        })
      ),
    ]);
    // Тумблер однопредметного режиму + вибір будь-якого предмету (не лише обов'язкових).
    const singleMode = h("input", {
      type: "checkbox",
      checked: enableMode || !!(edit && edit.singleSubjectMode),
    });
    const defaultSubject =
      (edit && edit.singleSubject) || (state.subjects.length ? state.subjects[0].slug : "");
    const subjectSelect = h(
      "select",
      { class: "tb-select" },
      state.subjects.map((s) =>
        h("option", { value: s.slug, text: s.name, selected: s.slug === defaultSubject })
      )
    );
    const subjectField = h("label", { class: "tb-field tb-mode-subject" }, [
      h("span", { class: "tb-label", text: "Предмет" }),
      subjectSelect,
    ]);
    subjectField.hidden = !singleMode.checked;
    singleMode.addEventListener("change", () => {
      subjectField.hidden = !singleMode.checked;
    });
    const modeBox = h("div", { class: "tb-mode-box" }, [
      h("label", { class: "tb-mode-line" }, [
        singleMode,
        h("span", { text: "Тільки один предмет у тесті" }),
      ]),
      subjectField,
      h("span", {
        class: "tb-hint",
        text: "У тест потраплять лише питання обраного предмета з цього ж варіанта. Інші предмети й інші варіанти не додаються.",
      }),
    ]);

    // Час таймера задається окремо для кожного варіанта й зберігається у знімку сесії.
    const timerInput = h("input", {
      type: "number",
      class: "tb-input",
      min: "1",
      max: "360",
      step: "1",
      value: String(edit && edit.timerMinutes ? edit.timerMinutes : 120),
    });
    const timerField = h("label", { class: "tb-field" }, [
      h("span", { class: "tb-label", text: "Час на тест, хвилин" }),
      timerInput,
      h("span", { class: "tb-hint", text: "Від 1 до 360 хвилин. Для однопредметного варіанта це весь час тесту." }),
    ]);

    const error = h("div", { class: "tb-error", role: "alert" });
    const save = h("button", { type: "button", class: "btn-admin", text: edit ? "Зберегти" : "Створити варіант" });

    const close = () => overlay.classList.remove("open");
    save.addEventListener("click", async () => {
      save.disabled = true;
      error.textContent = "";
      try {
        const variantFields = {
          singleSubjectMode: singleMode.checked,
          singleSubject: singleMode.checked ? subjectSelect.value : "",
          timerMinutes: Number(timerInput.value),
        };
        if (edit) {
          await api("PATCH", "/admin/test-builder/variants/" + edit.number, {
            title: title.value,
            description: desc.value,
            ...variantFields,
          });
          close();
          await loadVariants();
          if (state.openVariant === edit.number) renderPanelHead();
        } else {
          const data = await api("POST", "/admin/test-builder/variants", {
            title: title.value,
            description: desc.value,
            copyFrom: copy.value === "" ? undefined : Number(copy.value),
            ...variantFields,
          });
          close();
          await loadVariants();
          await openVariant(data.variant.number);
        }
        notifyVariantsChanged();
      } catch (e) {
        error.textContent = e.message;
      } finally {
        save.disabled = false;
      }
    });

    overlay.appendChild(
      h("div", { class: "tb-dialog narrow", role: "dialog", "aria-modal": "true" }, [
        h("div", { class: "tb-dialog-head" }, [
          h("h3", { text: edit ? "Варіант " + edit.number : "Новий варіант тесту" }),
          h("button", { type: "button", class: "tb-icon-btn", text: "✕", "aria-label": "Закрити", onclick: close }),
        ]),
        h("div", { class: "tb-dialog-body" }, [
          h("label", { class: "tb-field" }, [h("span", { class: "tb-label", text: "Назва" }), title]),
          h("label", { class: "tb-field" }, [h("span", { class: "tb-label", text: "Опис" }), desc]),
          modeBox,
          timerField,
          edit
            ? null
            : h("label", { class: "tb-field" }, [
                h("span", { class: "tb-label", text: "Основа" }),
                copy,
                h("span", {
                  class: "tb-hint",
                  text: "Копія бере всі питання обраного варіанта — їх можна змінювати, не зачіпаючи оригінал.",
                }),
              ]),
        ]),
        h("div", { class: "tb-dialog-foot" }, [
          error,
          h("button", { type: "button", class: "btn-admin secondary", text: "Скасувати", onclick: close }),
          save,
        ]),
      ])
    );
    overlay.classList.add("open");
    setTimeout(() => title.focus(), 30);
  }

  /* ---------- панель питань варіанта ---------- */
  function closePanel() {
    state.openVariant = null;
    els.panel.hidden = true;
    closeImportPreview();
    renderVariants();
  }

  async function openVariant(number) {
    state.openVariant = number;
    const v = variantByNumber(number);
    if (v && v.singleSubjectMode) state.subject = v.singleSubject;
    else if (!state.subject) state.subject = state.subjects.length ? state.subjects[0].slug : null;
    els.panel.hidden = false;
    renderVariants();
    renderPanelHead();
    await loadQuestions();
    els.panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderPanelHead() {
    const v = variantByNumber(state.openVariant);
    if (!v) return;
    els.panelTitle.textContent = variantLabel(v);
    els.panelDesc.textContent = v.builtin
      ? "Вбудований бланк доступний лише для перегляду. Щоб змінити питання — створіть копію."
      : v.description || "Додавайте питання за предметами. Порядок у списку — порядок у тесті.";

    // В однопредметному варіанті в конструкторі не показуємо інші предмети взагалі.
    if (v.singleSubjectMode && state.subject !== v.singleSubject) state.subject = v.singleSubject;
    const visibleSubjects = v.singleSubjectMode
      ? state.subjects.filter((s) => s.slug === v.singleSubject)
      : state.subjects;

    els.subjects.textContent = "";
    visibleSubjects.forEach((s) => {
      const n = (v.counts && v.counts[s.slug]) || 0;
      els.subjects.appendChild(
        h(
          "button",
          {
            type: "button",
            class: "tb-subject" + (s.slug === state.subject ? " active" : "") + (n === 0 ? " is-empty" : ""),
            title: "Блок " + s.block,
            onclick: () => {
              state.subject = s.slug;
              renderPanelHead();
              loadQuestions();
            },
          },
          [h("span", { text: s.name }), h("span", { class: "tb-subject-count", text: String(n) })]
        )
      );
    });

    const notes = [];
    let warn = false;
    if (!v.builtin) {
      if (v.singleSubjectMode) {
        const name = v.singleSubjectName || subjectName(v.singleSubject);
        notes.push(
          "Увімкнено режим «один предмет»: у тест потрапляють лише питання предмета «" +
            name +
            "» з цього ж варіанта. Питання інших предметів і варіантів не використовуються."
        );
        if (missingRequired(v).length) {
          warn = true;
          notes.push("Варіант ще не можна призначити учням: додайте хоча б одне питання з предмета «" + name + "».");
        }
      } else {
        const missing = missingRequired(v);
        if (missing.length) {
          warn = true;
          notes.push(
            "Варіант ще не можна призначити учням: немає питань з обов'язкових предметів — " +
              missing.map(subjectName).join(", ") +
              "."
          );
        } else {
          const noElective = state.subjects
            .filter((s) => !REQUIRED_SUBJECTS.includes(s.slug) && !(v.counts && v.counts[s.slug] > 0))
            .map((s) => s.name);
          if (noElective.length) {
            notes.push(
              "Немає питань з предметів за вибором: " +
                noElective.join(", ") +
                ". Учні з таким предметом отримають тест без нього."
            );
          }
        }
      }
      if (v.isStudentVariant) {
        notes.push(
          "Цей варіант зараз призначено учням. Правки не оновлюють уже розпочаті сесії — змінюйте питання до початку тестування."
        );
      }
    }
    els.panelNote.hidden = notes.length === 0;
    els.panelNote.className = "tb-note" + (warn ? " warn" : "");
    els.panelNote.textContent = notes.join(" ");
  }

  async function loadQuestions() {
    if (state.openVariant == null || !state.subject) return;
    const variant = state.openVariant;
    const subject = state.subject;
    els.list.textContent = "";
    els.list.appendChild(h("div", { class: "tb-empty", text: "Завантаження…" }));
    try {
      const data = await api(
        "GET",
        "/admin/test-builder/questions?variant=" + variant + "&subject=" + encodeURIComponent(subject)
      );
      if (state.openVariant !== variant || state.subject !== subject) return; // уже перемкнули
      state.questions = data.questions || [];
      state.editable = !!data.editable;
      renderQuestions();
    } catch (e) {
      els.list.textContent = "";
      els.list.appendChild(h("div", { class: "tb-empty", text: e.message }));
    }
  }

  function answerSummary(q) {
    const marks = marksFor(q.subject);
    const markOf = (list, key) => {
      const i = (list || []).findIndex((o) => o && String(o.key) === String(key));
      return i >= 0 && marks[i] ? marks[i] : String(key);
    };
    const ca = q.correctAnswer;
    if (q.type === "single_choice") return markOf(q.options, ca);
    if (q.type === "multi_select") return (Array.isArray(ca) ? ca : []).map((k) => markOf(q.options, k)).join(", ");
    if (q.type === "open_numeric" || q.type === "number") return String(ca == null ? "" : ca) + (q.unit ? " " + q.unit : "");
    if (q.type === "matching" && ca && typeof ca === "object") {
      return (q.leftItems || [])
        .map((l, i) => i + 1 + "–" + markOf(q.rightItems, ca[l.key]))
        .join(", ");
    }
    if (q.type === "sequence") return (Array.isArray(ca) ? ca : []).map((k) => markOf(q.items, k)).join(" → ");
    if (ca && typeof ca === "object") {
      return Object.keys(ca)
        .map((k) => k + ": " + ca[k])
        .join("; ");
    }
    return String(ca == null ? "" : ca);
  }

  function renderQuestions() {
    els.addBtn.hidden = !state.editable;
    if (els.importBtn) els.importBtn.hidden = !state.editable;
    els.list.textContent = "";
    if (state.questions.length === 0) {
      els.list.appendChild(
        h("div", {
          class: "tb-empty",
          text: state.editable
            ? "У цьому предметі ще немає питань. Натисніть «Додати питання»."
            : "У цьому предметі немає питань.",
        })
      );
      return;
    }
    state.questions.forEach((q, i) => {
      const text = plain(q.questionText) || plain(q.htmlText) || "(умова лише із зображенням)";
      const canEdit = state.editable && q.type !== "cloze_matching";
      const actions = state.editable
        ? h("div", { class: "tb-q-actions" }, [
            h("button", { type: "button", class: "tb-icon-btn", text: "↑", title: "Вище", disabled: i === 0, onclick: () => move(i, -1) }),
            h("button", {
              type: "button",
              class: "tb-icon-btn",
              text: "↓",
              title: "Нижче",
              disabled: i === state.questions.length - 1,
              onclick: () => move(i, 1),
            }),
            h("button", {
              type: "button",
              class: "tb-icon-btn",
              text: "✎",
              title: canEdit ? "Редагувати" : "Цей тип питання не редагується у формі",
              disabled: !canEdit,
              onclick: () => openEditor(q),
            }),
            h("button", { type: "button", class: "tb-icon-btn", text: "⧉", title: "Дублювати", onclick: () => duplicate(q) }),
            h("button", { type: "button", class: "tb-icon-btn danger", text: "🗑", title: "Видалити", onclick: () => remove(q) }),
          ])
        : null;

      els.list.appendChild(
        h("div", { class: "tb-q" + (q.isActive === false ? " is-off" : "") }, [
          h("div", { class: "tb-q-num", text: String(i + 1) }),
          h("div", { class: "tb-q-main" }, [
            h("div", { class: "tb-q-text", text: cut(text, 240) }),
            h("div", { class: "tb-q-meta" }, [
              h("span", { class: "tb-badge accent", text: TYPE_NAMES[q.type] || q.type }),
              q.imagePath || (q.images && q.images.length) ? h("span", { class: "tb-badge", text: "зображення" }) : null,
              q.isActive === false ? h("span", { class: "tb-badge warn", text: "вимкнено" }) : null,
              h("span", { class: "tb-q-answer" }, ["Відповідь: ", h("b", { text: cut(answerSummary(q), 120) || "—" })]),
            ]),
          ]),
          actions,
        ])
      );
    });
  }

  async function afterQuestionsChanged() {
    await Promise.all([loadQuestions(), loadVariants()]);
    renderPanelHead();
    notifyVariantsChanged();
  }

  async function move(index, delta) {
    const list = state.questions.slice();
    const j = index + delta;
    if (j < 0 || j >= list.length) return;
    const tmp = list[index];
    list[index] = list[j];
    list[j] = tmp;
    state.questions = list;
    renderQuestions();
    try {
      await api("POST", "/admin/test-builder/questions/reorder", {
        variant: state.openVariant,
        subject: state.subject,
        ids: list.map((q) => q._id),
      });
    } catch (e) {
      window.alert(e.message);
      loadQuestions();
    }
  }

  async function duplicate(q) {
    try {
      await api("POST", "/admin/test-builder/questions/" + q._id + "/duplicate");
      await afterQuestionsChanged();
    } catch (e) {
      window.alert(e.message);
    }
  }

  async function remove(q) {
    if (!window.confirm("Видалити питання? Цю дію не можна скасувати.")) return;
    try {
      await api("DELETE", "/admin/test-builder/questions/" + q._id);
      await afterQuestionsChanged();
    } catch (e) {
      window.alert(e.message);
    }
  }

  /* ---------- редактор питання ---------- */
  let ed = null;

  function blankRows(n) {
    return Array.from({ length: n }, () => ({ text: "", image: "", html: "", correct: false, match: "", pos: "" }));
  }

  function editorStateFrom(q) {
    const s = {
      id: q ? q._id : null,
      type: q ? (q.type === "number" ? "open_numeric" : q.type) : "single_choice",
      questionText: q && q.questionText && q.questionText !== " " ? q.questionText : "",
      htmlText: (q && q.htmlText) || "",
      instructionHtml: (q && q.instructionHtml) || "",
      questionTextAfterImage: (q && q.questionTextAfterImage) || "",
      questionStemUseHtml: !!(q && q.questionStemUseHtml),
      imagePath: (q && q.imagePath) || "",
      images: q && Array.isArray(q.images) ? q.images.slice() : [],
      isActive: !q || q.isActive !== false,
      unit: (q && q.unit) || "",
      openAnswer: "",
      matchLayout: (q && q.matchLayout) || "",
      options: blankRows(4),
      left: blankRows(4),
      right: blankRows(5),
      seq: blankRows(4),
      subs: [{ question: "", correctAnswer: "" }, { question: "", correctAnswer: "" }],
    };
    if (!q) return s;

    const ca = q.correctAnswer;
    const row = (o) => ({ text: o.text || "", image: o.image || "", html: o.html || "", correct: false, match: "", pos: "" });
    if (q.type === "single_choice" || q.type === "multi_select") {
      const correct = new Set((Array.isArray(ca) ? ca : [ca]).map(String));
      s.options = (q.options || []).map((o) => ({ ...row(o), correct: correct.has(String(o.key)) }));
    } else if (q.type === "open_numeric" || q.type === "number") {
      s.openAnswer = ca == null ? "" : String(ca);
    } else if (q.type === "matching") {
      const rightKeys = (q.rightItems || []).map((r) => String(r.key));
      s.right = (q.rightItems || []).map(row);
      s.left = (q.leftItems || []).map((l) => {
        const idx = ca && typeof ca === "object" ? rightKeys.indexOf(String(ca[l.key])) : -1;
        return { ...row(l), match: idx >= 0 ? String(idx) : "" };
      });
    } else if (q.type === "sequence") {
      const order = Array.isArray(ca) ? ca.map(String) : [];
      s.seq = (q.items || []).map((it) => {
        const p = order.indexOf(String(it.key));
        return { ...row(it), pos: p >= 0 ? String(p + 1) : "" };
      });
    } else if (q.type === "structured_open") {
      s.subs = (q.subQuestions || []).map((sq) => ({
        question: sq.question || "",
        correctAnswer: (ca && typeof ca === "object" && ca[sq.key]) || sq.correctAnswer || "",
      }));
    }
    return s;
  }

  /** Збирає тіло запиту: позначки рядків призначаються за порядком (те, що побачить учень). */
  function buildPayloadFrom(source, subject) {
    const ed = source;
    const marks = marksFor(subject);
    const item = (r, key) => {
      const o = { key, text: r.text.trim() };
      if (r.image && r.image.trim()) o.image = r.image.trim();
      if (r.html && r.html.trim()) o.html = r.html.trim();
      return o;
    };
    const filled = (rows) => rows.filter((r) => r.text.trim() || (r.image && r.image.trim()) || (r.html && r.html.trim()));

    const body = {
      type: ed.type,
      questionText: ed.questionText,
      htmlText: ed.htmlText,
      instructionHtml: ed.instructionHtml,
      questionTextAfterImage: ed.questionTextAfterImage,
      questionStemUseHtml: ed.questionStemUseHtml,
      imagePath: ed.imagePath,
      images: ed.images,
      isActive: ed.isActive,
    };

    if (ed.type === "single_choice" || ed.type === "multi_select") {
      const rows = filled(ed.options);
      body.options = rows.map((r, i) => item(r, marks[i]));
      const correct = rows.map((r, i) => (r.correct ? marks[i] : null)).filter(Boolean);
      body.correctAnswer = ed.type === "single_choice" ? correct[0] || "" : correct;
    } else if (ed.type === "open_numeric") {
      body.correctAnswer = ed.openAnswer.trim().replace(",", ".");
      body.unit = ed.unit;
    } else if (ed.type === "matching") {
      // індекси правих рядків рахуються до відкидання порожніх
      const rightIndexToKey = {};
      const right = [];
      ed.right.forEach((r, i) => {
        if (!(r.text.trim() || r.html.trim())) return;
        rightIndexToKey[i] = marks[right.length];
        right.push(item(r, marks[right.length]));
      });
      const left = [];
      const correct = {};
      filled(ed.left).forEach((r) => {
        const key = String(left.length + 1);
        left.push(item(r, key));
        correct[key] = r.match !== "" ? rightIndexToKey[Number(r.match)] || "" : "";
      });
      body.leftItems = left;
      body.rightItems = right;
      body.correctAnswer = correct;
      body.matchLayout = ed.matchLayout;
    } else if (ed.type === "sequence") {
      const rows = filled(ed.seq);
      body.items = rows.map((r, i) => item(r, marks[i]));
      const order = rows
        .map((r, i) => ({ key: marks[i], pos: Number(r.pos) }))
        .filter((x) => Number.isInteger(x.pos) && x.pos >= 1)
        .sort((a, b) => a.pos - b.pos);
      const positions = new Set(order.map((x) => x.pos));
      body.correctAnswer = positions.size === rows.length ? order.map((x) => x.key) : [];
    } else if (ed.type === "structured_open") {
      body.subQuestions = ed.subs
        .filter((s) => s.question.trim())
        .map((s, i) => ({ key: String(i + 1), question: s.question.trim(), correctAnswer: s.correctAnswer.trim() }));
    }
    return body;
  }

  function buildPayload() {
    return buildPayloadFrom(ed, state.subject);
  }

  function field(label, control, hint) {
    return h("label", { class: "tb-field" }, [
      h("span", { class: "tb-label", text: label }),
      control,
      hint ? h("span", { class: "tb-hint", text: hint }) : null,
    ]);
  }

  function bound(tag, props, obj, key) {
    const el = h(tag, props);
    el.value = obj[key] == null ? "" : obj[key];
    el.addEventListener("input", () => {
      obj[key] = el.value;
    });
    return el;
  }

  function rowsEditor(rows, opts) {
    const marks = opts.numbered ? rows.map((_, i) => String(i + 1)) : marksFor(state.subject);
    const wrap = h("div", { class: "tb-rows" });
    rows.forEach((r, i) => {
      const cls = "tb-item" + (opts.mark ? "" : opts.select ? " with-select" : " no-mark");
      const cells = [h("span", { class: "tb-key", text: marks[i] || String(i + 1) })];
      if (opts.mark) {
        const mark = h("input", {
          type: opts.mark === "radio" ? "radio" : "checkbox",
          class: "tb-mark",
          name: "tbCorrect",
          title: "Правильна відповідь",
          checked: r.correct,
        });
        mark.addEventListener("change", () => {
          if (opts.mark === "radio") rows.forEach((x) => (x.correct = false));
          r.correct = mark.checked;
        });
        cells.push(mark);
      }
      cells.push(bound("input", { type: "text", class: "tb-input", placeholder: opts.placeholder || "Текст" }, r, "text"));
      if (opts.select) cells.push(opts.select(r, i));
      cells.push(
        h("button", {
          type: "button",
          class: "tb-icon-btn danger",
          text: "✕",
          title: "Прибрати рядок",
          disabled: rows.length <= 2,
          onclick: () => {
            rows.splice(i, 1);
            if (opts.onRemove) opts.onRemove(i);
            renderEditorBody();
          },
        })
      );
      const line = h("div", { class: cls }, cells);
      if (opts.image) {
        line.appendChild(
          h("div", { class: "tb-item-sub" }, [
            imageInput(r, "image", "Зображення варіанта: посилання або завантажте файл (необов'язково)"),
          ])
        );
      }
      wrap.appendChild(line);
    });
    wrap.appendChild(
      h("div", {}, [
        h("button", {
          type: "button",
          class: "btn-admin small secondary",
          text: "+ Додати рядок",
          disabled: rows.length >= MAX_ROWS,
          onclick: () => {
            rows.push(blankRows(1)[0]);
            renderEditorBody();
          },
        }),
      ])
    );
    return wrap;
  }

  function typeSpecific() {
    if (ed.type === "single_choice" || ed.type === "multi_select") {
      const single = ed.type === "single_choice";
      if (single) {
        let seen = false;
        ed.options.forEach((o) => {
          if (o.correct && seen) o.correct = false;
          if (o.correct) seen = true;
        });
      }
      return h("div", { class: "tb-field" }, [
        h("span", { class: "tb-label", text: "Варіанти відповіді" }),
        h("span", {
          class: "tb-hint",
          text: single ? "Позначте кружечком один правильний варіант." : "Позначте галочками всі правильні варіанти.",
        }),
        rowsEditor(ed.options, { mark: single ? "radio" : "checkbox", image: true, placeholder: "Текст варіанта" }),
      ]);
    }

    if (ed.type === "open_numeric") {
      return h("div", { class: "tb-row2" }, [
        field(
          "Правильна відповідь",
          bound("input", { type: "text", class: "tb-input", inputmode: "decimal", placeholder: "Наприклад: 12.5" }, ed, "openAnswer"),
          "Учень вводить число; кома й крапка вважаються однаковими."
        ),
        field("Одиниця виміру", bound("input", { type: "text", class: "tb-input", placeholder: "Необов'язково: м, кг, %" }, ed, "unit")),
      ]);
    }

    if (ed.type === "matching") {
      const marks = marksFor(state.subject);
      const rightSelect = (r) => {
        const sel = h("select", { class: "tb-select", title: "Правильна пара" }, [
          h("option", { value: "", text: "пара…" }),
          ...ed.right.map((_, ri) => h("option", { value: String(ri), text: marks[ri] || String(ri + 1), selected: r.match === String(ri) })),
        ]);
        sel.addEventListener("change", () => {
          r.match = sel.value;
        });
        return sel;
      };
      const layout = h("select", { class: "tb-select" }, [
        h("option", { value: "", text: "Списки, що розкриваються", selected: ed.matchLayout === "" }),
        h("option", { value: "grid", text: "Сітка, як на бланку", selected: ed.matchLayout === "grid" }),
        h("option", { value: "drag", text: "Перетягування", selected: ed.matchLayout === "drag" }),
      ]);
      layout.addEventListener("change", () => {
        ed.matchLayout = layout.value;
      });
      return h("div", { class: "tb-field" }, [
        h("div", { class: "tb-cols" }, [
          h("div", { class: "tb-field" }, [
            h("span", { class: "tb-label", text: "Що зіставляють (1, 2, 3…)" }),
            rowsEditor(ed.left, { numbered: true, select: rightSelect, placeholder: "Твердження" }),
          ]),
          h("div", { class: "tb-field" }, [
            h("span", { class: "tb-label", text: "Варіанти (А, Б, В…)" }),
            rowsEditor(ed.right, {
              placeholder: "Варіант",
              onRemove: (removed) => {
                ed.left.forEach((l) => {
                  if (l.match === "") return;
                  const m = Number(l.match);
                  l.match = m === removed ? "" : m > removed ? String(m - 1) : l.match;
                });
              },
            }),
          ]),
        ]),
        field("Вигляд для учня", layout),
      ]);
    }

    if (ed.type === "sequence") {
      const posSelect = (r) => {
        const sel = h("select", { class: "tb-select", title: "Місце в правильному порядку" }, [
          h("option", { value: "", text: "місце…" }),
          ...ed.seq.map((_, i) => h("option", { value: String(i + 1), text: i + 1 + "-й", selected: r.pos === String(i + 1) })),
        ]);
        sel.addEventListener("change", () => {
          r.pos = sel.value;
        });
        return sel;
      };
      return h("div", { class: "tb-field" }, [
        h("span", { class: "tb-label", text: "Елементи послідовності" }),
        h("span", {
          class: "tb-hint",
          text: "Запишіть елементи так, як їх побачить учень, і для кожного вкажіть його місце в правильному порядку.",
        }),
        rowsEditor(ed.seq, {
          select: posSelect,
          placeholder: "Елемент",
          onRemove: () => ed.seq.forEach((x) => (x.pos = "")),
        }),
      ]);
    }

    if (ed.type === "structured_open") {
      const wrap = h("div", { class: "tb-rows" });
      ed.subs.forEach((s, i) => {
        wrap.appendChild(
          h("div", { class: "tb-item with-select" }, [
            h("span", { class: "tb-key", text: String(i + 1) }),
            bound("input", { type: "text", class: "tb-input", placeholder: "Підпитання" }, s, "question"),
            bound("input", { type: "text", class: "tb-input", placeholder: "Відповідь" }, s, "correctAnswer"),
            h("button", {
              type: "button",
              class: "tb-icon-btn danger",
              text: "✕",
              disabled: ed.subs.length <= 1,
              onclick: () => {
                ed.subs.splice(i, 1);
                renderEditorBody();
              },
            }),
          ])
        );
      });
      wrap.appendChild(
        h("div", {}, [
          h("button", {
            type: "button",
            class: "btn-admin small secondary",
            text: "+ Додати підпитання",
            disabled: ed.subs.length >= 10,
            onclick: () => {
              ed.subs.push({ question: "", correctAnswer: "" });
              renderEditorBody();
            },
          }),
        ])
      );
      return h("div", { class: "tb-field" }, [h("span", { class: "tb-label", text: "Підпитання та відповіді" }), wrap]);
    }
    return null;
  }

  let editorBody = null;

  function renderEditorBody() {
    if (!editorBody) return;
    editorBody.textContent = "";

    const types = h(
      "div",
      { class: "tb-types" },
      TYPES.map((t) =>
        h(
          "button",
          {
            type: "button",
            class: "tb-type" + (t.id === ed.type ? " active" : ""),
            onclick: () => {
              ed.type = t.id;
              renderEditorBody();
            },
          },
          [t.name, h("small", { text: t.hint })]
        )
      )
    );

    const stem = bound("textarea", { class: "tb-textarea", placeholder: "Текст завдання" }, ed, "questionText");
    const stemHtml = h("label", { class: "tb-check" }, [
      (() => {
        const cb = h("input", { type: "checkbox", checked: ed.questionStemUseHtml });
        cb.addEventListener("change", () => {
          ed.questionStemUseHtml = cb.checked;
        });
        return cb;
      })(),
      "Умова містить HTML-теги (наприклад <strong>, <sub>, <sup>)",
    ]);
    const active = h("label", { class: "tb-check" }, [
      (() => {
        const cb = h("input", { type: "checkbox", checked: ed.isActive });
        cb.addEventListener("change", () => {
          ed.isActive = cb.checked;
        });
        return cb;
      })(),
      "Питання ввімкнене (потрапляє в тест)",
    ]);

    const advanced = h("details", { class: "tb-details" }, [
      h("summary", { text: "Додатково: HTML-умова, інструкція, текст після зображення" }),
      field(
        "Умова у форматі HTML",
        bound("textarea", { class: "tb-textarea code", placeholder: "<p>…</p>" }, ed, "htmlText"),
        "Якщо заповнено — учень бачить цей HTML замість звичайного тексту умови."
      ),
      field("Інструкція над завданням (HTML)", bound("textarea", { class: "tb-textarea code" }, ed, "instructionHtml")),
      field("Текст після зображення", bound("textarea", { class: "tb-textarea" }, ed, "questionTextAfterImage")),
    ]);
    if (ed.htmlText || ed.instructionHtml || ed.questionTextAfterImage) advanced.open = true;

    [
      h("div", { class: "tb-field" }, [h("span", { class: "tb-label", text: "Тип питання" }), types]),
      field("Умова", stem),
      stemHtml,
      field(
        "Зображення до умови",
        imageInput(ed, "imagePath", "https://… , /images/назва.png або завантажте файл"),
        "Завантажте файл (PNG, JPEG, GIF, WebP, до 4 МБ) або вкажіть посилання. Однакові файли не зберігаються двічі."
      ),
      typeSpecific(),
      advanced,
      active,
    ].forEach((node) => node && editorBody.appendChild(node));
  }

  /** preview — якщо питання ще не збережене: зберегти зміни лише в чорновику прев'ю. */
  function openEditor(q, preview) {
    ed = editorStateFrom(q || null);
    const overlay = els.editorOverlay;
    overlay.textContent = "";
    editorBody = h("div", { class: "tb-dialog-body" });
    const error = h("div", { class: "tb-error", role: "alert" });
    const save = h("button", { type: "button", class: "btn-admin", text: q ? "Зберегти зміни" : "Додати питання" });
    const close = () => {
      overlay.classList.remove("open");
      ed = null;
      editorBody = null;
    };

    save.addEventListener("click", async () => {
      save.disabled = true;
      error.textContent = "";
      try {
        const body = preview ? buildPayloadFrom(ed, q.subject || state.subject) : buildPayload();
        if (preview) {
          Object.assign(q, body);
          q.subject = q.subject || state.subject;
          q.needsReview = false;
          q.reviewReasons = [];
          close();
          preview.onSave();
          return;
        }
        if (ed.id) {
          await api("PUT", "/admin/test-builder/questions/" + ed.id, body);
        } else {
          await api("POST", "/admin/test-builder/questions", {
            ...body,
            variant: state.openVariant,
            subject: state.subject,
          });
        }
        close();
        await afterQuestionsChanged();
      } catch (e) {
        error.textContent = e.message;
      } finally {
        save.disabled = false;
      }
    });

    overlay.appendChild(
      h("div", { class: "tb-dialog", role: "dialog", "aria-modal": "true" }, [
        h("div", { class: "tb-dialog-head" }, [
          h("h3", {
            text:
              (preview
                ? "Редагування імпортованого питання"
                : q
                  ? "Редагування питання"
                  : "Нове питання") +
              " · " +
              subjectName(q && q.subject ? q.subject : state.subject),
          }),
          h("button", { type: "button", class: "tb-icon-btn", text: "✕", "aria-label": "Закрити", onclick: close }),
        ]),
        editorBody,
        h("div", { class: "tb-dialog-foot" }, [
          error,
          h("button", { type: "button", class: "btn-admin secondary", text: "Скасувати", onclick: close }),
          save,
        ]),
      ])
    );
    renderEditorBody();
    overlay.classList.add("open");
    overlay.scrollTop = 0;
  }

  /* ---------- імпорт з DOCX / DOC / PDF ---------- */

  function closeImportPreview() {
    els.importOverlay.classList.remove("open");
    els.importOverlay.textContent = "";
    state.importDrafts = [];
    state.importMeta = null;
  }

  function showImportLoading(fileName) {
    els.importOverlay.textContent = "";
    els.importOverlay.appendChild(
      h("div", { class: "tb-dialog narrow", role: "dialog", "aria-modal": "true" }, [
        h("div", { class: "tb-dialog-head" }, [h("h3", { text: "Розбір документа" })]),
        h("div", { class: "tb-dialog-body" }, [
          h("p", { class: "tb-hint", text: "Читаємо файл і визначаємо питання, варіанти та правильні відповіді…" }),
          h("p", { class: "tb-import-file", text: fileName }),
        ]),
      ])
    );
    els.importOverlay.classList.add("open");
  }

  function remapDraftSubject(draft, newSubject) {
    const oldSubject = draft.subject || state.subject;
    if (oldSubject === newSubject) return;
    const oldMarks = marksFor(oldSubject);
    const newMarks = marksFor(newSubject);
    const map = {};
    oldMarks.forEach((key, i) => {
      map[key] = newMarks[i] || key;
    });
    const remap = (value) => {
      if (Array.isArray(value)) return value.map(remap);
      if (value && typeof value === "object") {
        const out = {};
        Object.entries(value).forEach(([k, v]) => {
          out[k] = remap(v);
        });
        return out;
      }
      return Object.prototype.hasOwnProperty.call(map, String(value)) ? map[String(value)] : value;
    };
    ["options", "rightItems", "items"].forEach((key) => {
      if (Array.isArray(draft[key])) {
        draft[key] = draft[key].map((row, i) => ({ ...row, key: newMarks[i] || row.key }));
      }
    });
    if (draft.type === "sequence") {
      draft.correctAnswer = remap(draft.correctAnswer);
    } else if (draft.type === "matching") {
      const ca = draft.correctAnswer && typeof draft.correctAnswer === "object" ? draft.correctAnswer : {};
      draft.correctAnswer = Object.fromEntries(Object.entries(ca).map(([k, v]) => [k, remap(v)]));
    } else {
      draft.correctAnswer = remap(draft.correctAnswer);
    }
    draft.subject = newSubject;
  }

  function renderImportPreview() {
    const meta = state.importMeta || {};
    const overlay = els.importOverlay;
    overlay.textContent = "";

    const body = h("div", { class: "tb-dialog-body tb-import-body" });
    const engineText =
      meta.engine === "groq"
        ? `ШІ (${meta.aiModel || "Groq"})`
        : meta.aiAvailable === false
          ? "евристика (GROQ_API_KEY не задано)"
          : "евристика";

    body.appendChild(
      h("div", { class: "tb-import-summary" }, [
        h("span", { class: "tb-badge accent", text: "Знайдено: " + state.importDrafts.length }),
        h("span", { class: "tb-badge", text: "Розбір: " + engineText }),
        meta.fileName ? h("span", { class: "tb-badge", text: cut(meta.fileName, 50) }) : null,
      ])
    );
    body.appendChild(
      h("p", {
        class: "tb-hint",
        text:
          "Перевірте розпізнані питання. Натисніть «Редагувати», щоб виправити умову, варіанти або правильну відповідь. Після імпорту питання потраплять у поточний предмет варіанта.",
      })
    );
    (meta.warnings || []).forEach((warning) => {
      body.appendChild(h("div", { class: "tb-note warn", text: warning }));
    });

    if (state.importDrafts.length === 0) {
      body.appendChild(h("div", { class: "tb-empty", text: "Питання не знайдено. Спробуйте інший файл або додайте питання вручну." }));
    }

    state.importDrafts.forEach((draft, i) => {
      const singleMode = !!(variantByNumber(state.openVariant) || {}).singleSubjectMode;
      const subjectSelect = h(
        "select",
        { class: "tb-select tb-import-subject", disabled: singleMode },
        state.subjects.map((s) =>
          h("option", { value: s.slug, text: s.name, selected: draft.subject === s.slug })
        )
      );
      subjectSelect.addEventListener("change", () => {
        remapDraftSubject(draft, subjectSelect.value);
        renderImportPreview();
      });

      const editBtn = h("button", {
        type: "button",
        class: "btn-admin small secondary",
        text: "✎ Редагувати",
        disabled: draft.type === "cloze_matching",
        title: draft.type === "cloze_matching" ? "Цей тип не редагується у формі" : "",
        onclick: () => openEditor(draft, { onSave: renderImportPreview }),
      });
      const removeBtn = h("button", {
        type: "button",
        class: "btn-admin small secondary",
        text: "Видалити",
        onclick: () => {
          state.importDrafts.splice(i, 1);
          renderImportPreview();
        },
      });

      const badges = h("div", { class: "tb-q-meta" }, [
        h("span", { class: "tb-badge accent", text: TYPE_NAMES[draft.type] || draft.type }),
        h("span", { class: "tb-q-answer" }, ["Відповідь: ", h("b", { text: cut(answerSummary(draft), 140) || "—" })]),
        draft.needsReview ? h("span", { class: "tb-badge warn", text: "перевірити" }) : null,
      ]);

      const options = (draft.options || []).map((o, oi) =>
        h("div", { class: "tb-import-option" }, [
          h("span", { class: "tb-key", text: o.key || marksFor(draft.subject)[oi] || String(oi + 1) }),
          h("span", { text: cut(o.text, 200) }),
        ])
      );

      const card = h("div", { class: "tb-import-card" + (draft.needsReview ? " needs-review" : "") }, [
        h("div", { class: "tb-import-card-head" }, [
          h("span", { class: "tb-q-num", text: String(draft.sourceNumber || i + 1) }),
          singleMode ? h("span", { class: "tb-badge", text: subjectName(draft.subject) }) : subjectSelect,
          h("div", { class: "tb-import-card-actions" }, [editBtn, removeBtn]),
        ]),
        h("div", { class: "tb-import-stem", text: cut(draft.questionText, 700) || "(порожня умова)" }),
        badges,
        (draft.reviewReasons || []).length
          ? h("div", { class: "tb-import-reasons", text: draft.reviewReasons.join("; ") })
          : null,
        options.length ? h("div", { class: "tb-import-options" }, options) : null,
      ]);
      body.appendChild(card);
    });

    const cancel = h("button", {
      type: "button",
      class: "btn-admin secondary",
      text: "Скасувати",
      onclick: closeImportPreview,
    });
    const commit = h("button", {
      type: "button",
      class: "btn-admin success",
      text: `Імпортувати (${state.importDrafts.length})`,
      disabled: state.importDrafts.length === 0,
    });
    const error = h("div", { class: "tb-error", role: "alert" });

    commit.addEventListener("click", async () => {
      commit.disabled = true;
      error.textContent = "";
      try {
        const questions = state.importDrafts.map((draft, i) => {
          const subject = draft.subject || state.subject;
          if (draft.type === "cloze_matching") {
            return {
              type: "cloze_matching",
              subject,
              questionText: draft.questionText,
              textBody: draft.textBody || "",
              choices: draft.choices || [],
              correctAnswer: draft.correctAnswer || {},
              sourceNumber: draft.sourceNumber || i + 1,
            };
          }
          const payload = buildPayloadFrom(editorStateFrom(draft), subject);
          return { ...payload, subject, sourceNumber: draft.sourceNumber || i + 1 };
        });
        const result = await api("POST", "/admin/test-builder/import/questions", {
          variant: state.openVariant,
          defaultSubject: state.subject,
          fileName: meta.fileName || "document",
          questions,
        });
        closeImportPreview();
        await afterQuestionsChanged();
        window.alert(`Імпортовано питань: ${result.imported}`);
      } catch (e) {
        error.textContent = e.message;
      } finally {
        commit.disabled = false;
      }
    });

    overlay.appendChild(
      h("div", { class: "tb-dialog", role: "dialog", "aria-modal": "true" }, [
        h("div", { class: "tb-dialog-head" }, [
          h("h3", { text: "Прев'ю імпорту · Варіант " + state.openVariant }),
          h("button", { type: "button", class: "tb-icon-btn", text: "✕", "aria-label": "Закрити", onclick: closeImportPreview }),
        ]),
        body,
        h("div", { class: "tb-dialog-foot" }, [error, cancel, commit]),
      ])
    );
    overlay.classList.add("open");
    overlay.scrollTop = 0;
  }

  async function handleDocumentImport(file) {
    if (!file) return;
    if (!state.editable || state.openVariant == null) return;
    showImportLoading(file.name || "document");
    try {
      const data = await parseDocument(file);
      state.importMeta = data;
      state.importDrafts = Array.isArray(data.questions) ? data.questions : [];
      renderImportPreview();
    } catch (e) {
      closeImportPreview();
      const raw = String((e && e.message) || "");
      window.alert(
        raw && !/^(fetch failed|network error|failed to fetch)/i.test(raw)
          ? raw
          : "Сервер не відповів. Спробуйте ще раз або збережіть документ як DOCX."
      );
    } finally {
      if (els.importFile) els.importFile.value = "";
    }
  }

  /* ---------- запуск ---------- */
  els.newBtn.addEventListener("click", () => openVariantDialog({}));
  els.addBtn.addEventListener("click", () => openEditor(null));
  if (els.importBtn && els.importFile) {
    els.importBtn.addEventListener("click", () => els.importFile.click());
    els.importFile.addEventListener("change", () => handleDocumentImport(els.importFile.files && els.importFile.files[0]));
  }
  document.getElementById("tbClosePanel").addEventListener("click", closePanel);

  /** admin.js викликає це, коли відкривають розділ. */
  window.tbOnShow = function () {
    loadVariants().catch((e) => {
      els.grid.textContent = "";
      els.grid.appendChild(h("div", { class: "tb-empty", text: e.message }));
    });
  };

  if (section.classList.contains("active")) window.tbOnShow();
})();
