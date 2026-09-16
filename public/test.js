/**
 * ЗАСТАРІЛО: цей файл не підключений з public/test.html.
 * Актуальний UI тесту: GET /test.html → /js/test.js (+ /css/test.css).
 */
console.warn(
  "[DEPRECATED] public/test.js — старий одноекранний тест; відкрийте /test.html (підвантажує /js/test.js)."
);

const user = JSON.parse(localStorage.getItem("user") || "null");
/** Підтримка старих записів localStorage лише з полем _id */
const userId = user && String(user.id || user._id || "").trim();
const userInfo = document.getElementById("userInfo");
const startBtn = document.getElementById("startBtn");
const questionBox = document.getElementById("questionBox");
const questionText = document.getElementById("questionText");
const optionsBox = document.getElementById("optionsBox");
const finishBtn = document.getElementById("finishBtn");
const resultBox = document.getElementById("resultBox");
const timerBox = document.getElementById("timer");
const navigation = document.getElementById("navigation");
const blockTitle = document.getElementById("blockTitle");
const subjectPicker = document.getElementById("subjectPicker");
const subjectButtons = document.querySelectorAll(".subject-btn");
const selectedSubjectText = document.getElementById("selectedSubjectText");

let currentQuestionIndex = 0;
let currentSessionId = null;
let questions = [];
let blockQuestions = [];
let currentBlock = 1;
let timerInterval = null;
let answers = {};
let blockTime = 120 * 60;
let saveQueue = Promise.resolve();
let selectedSubject = localStorage.getItem("selectedSubject") || "";

if (!user || !userId) {
  window.location.href = "/index.html";
}

userInfo.textContent = `Користувач: ${user.surname || ""} ${user.name || ""}`.trim();

// ===== LOCAL STORAGE HELPERS =====
function getAnswersStorageKey() {
  return currentSessionId ? `answers_${currentSessionId}` : null;
}

function saveAnswersToLocal() {
  const key = getAnswersStorageKey();
  if (!key) return;
  localStorage.setItem(key, JSON.stringify(answers));
}

function loadAnswersFromLocal() {
  const key = getAnswersStorageKey();
  if (!key) return {};

  try {
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch (error) {
    console.error("Помилка читання answers з localStorage:", error);
    return {};
  }
}

function clearAnswersFromLocal() {
  const key = getAnswersStorageKey();
  if (!key) return;
  localStorage.removeItem(key);
}

function clearSessionMeta() {
  localStorage.removeItem("currentSessionId");
  localStorage.removeItem("currentBlock");
  clearAnswersFromLocal();
}

function toAnswersObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value;
}

function inferSelectedSubjectFromAnswers(answerMap) {
  const normalizedAnswers = toAnswersObject(answerMap);
  const answeredQuestionIds = Object.keys(normalizedAnswers).map((id) => String(id));

  const optionalSubjectQuestion = questions.find((q) => {
    return (
      Number(q.block) === 2 &&
      q.subject !== "Історія України" &&
      answeredQuestionIds.includes(String(q.id))
    );
  });

  return optionalSubjectQuestion?.subject || "";
}

function updateSubjectSelectionUi() {
  subjectButtons.forEach((button) => {
    const isActive = button.dataset.subject === selectedSubject;
    button.style.background = isActive ? "#0f7b3b" : "#1f3c88";
    button.style.color = "#fff";
  });

  if (selectedSubjectText) {
    selectedSubjectText.textContent = selectedSubject
      ? `Обраний предмет: ${selectedSubject}`
      : "Предмет не обрано";
  }

  if (startBtn) {
    startBtn.disabled = !selectedSubject;
    startBtn.style.opacity = selectedSubject ? "1" : "0.6";
    startBtn.style.cursor = selectedSubject ? "pointer" : "not-allowed";
  }
}

function setSelectedSubject(subjectName) {
  selectedSubject = subjectName || "";
  localStorage.setItem("selectedSubject", selectedSubject);
  try {
    const userData = JSON.parse(localStorage.getItem("user") || "{}");
    if (userData && typeof userData === "object") {
      userData.electiveSubject = selectedSubject;
      localStorage.setItem("user", JSON.stringify(userData));
    }
  } catch (error) {
    console.error("Не вдалося оновити electiveSubject у user:", error);
  }

  // Надіслати запит на сервер для оновлення electiveSubject користувача
  if (userId) {
    fetch("/update-elective-subject", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ userId, electiveSubject: selectedSubject })
    }).catch(error => {
      console.error("Не вдалося оновити electiveSubject на сервері:", error);
    });
  }

  updateSubjectSelectionUi();
}

subjectButtons.forEach((button) => {
  button.addEventListener("click", () => {
    setSelectedSubject(button.dataset.subject || "");
  });
});

updateSubjectSelectionUi();

/**
 * Майбутнє (не вмикати глобально): форматувати лише явно позначені фрагменти формул у тексті,
 * наприклад окремі токени або ділянки з розмітки з банку — не всі послідовності цифр у реченні.
 * Зараз не використовується; питання рендеряться як звичайний текст (textContent).
 */
function formatMarkedChemicalFormulaTokens(_text) {
  return String(_text ?? "");
}

// ===== START TEST =====
startBtn.addEventListener("click", async () => {
  if (!selectedSubject) {
    alert("Оберіть предмет на вибір перед стартом тесту.");
    return;
  }

  try {
    const sessionResponse = await fetch("/start-session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ userId, electiveSubject: selectedSubject })
    });

    const sessionData = await sessionResponse.json();

    if (!sessionResponse.ok || !sessionData.success || !sessionData.session) {
      throw new Error(sessionData.message || "Не вдалося створити сесію");
    }

    currentSessionId = sessionData.session.id;

    localStorage.setItem("currentSessionId", currentSessionId);
    localStorage.setItem("currentBlock", "1");

    const sessionResponse2 = await fetch(`/session/${currentSessionId}`);
    const sessionData2 = await sessionResponse2.json();
    const questionsResponse = await fetch(`/questions?sessionId=${currentSessionId}`);
    const questionsData = await questionsResponse.json();
    questions = Array.isArray(questionsData) ? questionsData : [];

    answers = {
      ...toAnswersObject(sessionData2.answers),
      ...toAnswersObject(loadAnswersFromLocal())
    };
    saveAnswersToLocal();

    questionBox.style.display = "block";
    startBtn.style.display = "none";
    if (subjectPicker) {
      subjectPicker.style.display = "none";
    }
    resultBox.innerHTML = "";

    await loadBlock(1);
  } catch (error) {
    console.error("Помилка старту тесту:", error);
    const msg = error && error.message ? error.message : "Не вдалося розпочати тест";
    alert(msg);
  }
});

// ===== LOAD BLOCK =====
async function loadBlock(blockNumber) {
  currentBlock = blockNumber;
  localStorage.setItem("currentBlock", String(blockNumber));

  if (currentSessionId) {
    try {
      await fetch("/update-block", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          sessionId: currentSessionId,
          currentBlock: blockNumber
        })
      });
    } catch (error) {
      console.error("Не вдалося оновити currentBlock:", error);
    }
  }

  blockQuestions = questions.filter((q) => {
    if (Number(q.block) !== Number(blockNumber)) return false;

    if (Number(blockNumber) === 1) {
      return q.subject === "Українська мова" || q.subject === "Математика";
    }

    if (Number(blockNumber) === 2) {
      return q.subject === "Історія України" || q.subject === selectedSubject;
    }

    return true;
  });
  currentQuestionIndex = 0;

  if (blockTitle) {
    blockTitle.textContent = `Блок ${blockNumber}`;
  }

  if (blockQuestions.length === 0) {
    questionText.textContent = `У блоці ${blockNumber} поки немає питань`;
    optionsBox.innerHTML = "";
    navigation.innerHTML = "";
    clearInterval(timerInterval);
    timerBox.textContent = "Час: --";
    return;
  }

  resultBox.innerHTML = "";
  renderNavigation();
  showQuestion(0);
  startTimer();
}

// ===== SHOW QUESTION =====
function showQuestion(index) {
  currentQuestionIndex = index;

  const question = blockQuestions[index];
  if (!question) return;

  questionText.innerHTML = "";
  if (question.image) {
    const stemImg = document.createElement("img");
    stemImg.src = question.image;
    stemImg.alt = "";
    stemImg.className = "question-stem-image";
    questionText.appendChild(stemImg);
  }
  const textEl = document.createElement("span");
  textEl.className = "question-text-body";
  textEl.textContent = question.question;
  questionText.appendChild(textEl);

  if (question.textBody && String(question.textBody).trim() !== "") {
    const bodyPre = document.createElement("pre");
    bodyPre.className = "question-text-body-cloze";
    bodyPre.textContent = question.textBody;
    questionText.appendChild(bodyPre);
  }

  optionsBox.innerHTML = "";

  if (!question.type || question.type === "single") {
    renderSingleQuestion(question);
  } else if (question.type === "open") {
    renderOpenQuestion(question);
  } else if (question.type === "structured_open") {
    renderStructuredOpenQuestion(question);
  } else if (question.type === "match") {
    renderMatchQuestion(question);
  } else if (question.type === "cloze_matching") {
    renderClozeMatchingQuestion(question);
  } else if (question.type === "sequence") {
    renderSequenceQuestion(question);
  } else if (question.type === "multi_select") {
    renderMultiSelectQuestion(question);
  }

  renderNavigation();
}

// ===== QUESTION TYPES =====
/** Значення для збереження: ключ A–E з банку, інакше текст варіанта (fallback). */
function singleChoiceValue(question, index) {
  const keys = question.optionKeys;
  if (Array.isArray(keys) && keys[index] != null && String(keys[index]).trim() !== "") {
    return keys[index];
  }
  const opts = question.options;
  const text = Array.isArray(opts) && opts[index] !== undefined ? opts[index] : "";
  if (String(text).trim() !== "") {
    return text;
  }
  const imgs = question.optionImages;
  if (Array.isArray(imgs) && imgs[index]) {
    return String.fromCharCode(65 + index);
  }
  return "";
}

function renderSingleQuestion(question) {
  if (!Array.isArray(question.options)) return;

  const images = question.optionImages;

  question.options.forEach((optionText, index) => {
    const value = singleChoiceValue(question, index);
    const label = document.createElement("label");
    label.className = "option";

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = `answer_${question.id}`;
    radio.value = value;

    if (answers[question.id] === value) {
      radio.checked = true;
    }

    radio.addEventListener("change", () => {
      autoSave(question.id, value);
    });

    label.appendChild(radio);

    const keyLetter =
      (Array.isArray(question.optionKeys) && question.optionKeys[index]) ||
      (Array.isArray(images) && images[index] ? String.fromCharCode(65 + index) : "");
    const mark = keyLetter ? `${keyLetter}) ` : "";
    if (Array.isArray(images) && images[index]) {
      const wrap = document.createElement("span");
      wrap.className = "option-with-image";
      const prefix = document.createElement("span");
      prefix.textContent = mark;
      const img = document.createElement("img");
      img.src = images[index];
      img.alt = keyLetter ? `Варіант ${keyLetter}` : `Варіант ${index + 1}`;
      img.className = "option-image";
      img.loading = "lazy";
      wrap.appendChild(prefix);
      wrap.appendChild(img);
      label.appendChild(wrap);
    } else {
      label.append(` ${mark}${optionText}`);
    }

    optionsBox.appendChild(label);
  });
}

function renderOpenQuestion(question) {
  const input = document.createElement("input");
  input.type = "text";
  const u = question.unit != null && String(question.unit).trim() !== "" ? String(question.unit).trim() : "";
  input.placeholder = u ? `Число (${u})` : "Введіть відповідь";
  input.value = answers[question.id] || "";
  input.className = "open-answer-input";

  input.addEventListener("blur", () => {
    const value = input.value.trim();
    autoSave(question.id, value);
  });

  optionsBox.appendChild(input);
}

function renderStructuredOpenQuestion(question) {
  const subs = Array.isArray(question.subQuestions) ? question.subQuestions : [];
  const saved = answers[question.id];
  const bag =
    typeof saved === "object" && saved !== null && !Array.isArray(saved) ? { ...saved } : {};

  subs.forEach((sub) => {
    const key = sub.key != null ? String(sub.key) : "";
    const row = document.createElement("div");
    row.className = "structured-sub-row";

    const lab = document.createElement("div");
    lab.className = "structured-sub-label";
    lab.textContent = sub.question || "";

    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Відповідь";
    input.className = "open-answer-input";
    input.dataset.subKey = key;
    input.value = key && bag[key] != null ? String(bag[key]) : "";

    input.addEventListener("blur", () => {
      const prev =
        typeof answers[question.id] === "object" && answers[question.id] !== null
          ? { ...answers[question.id] }
          : {};
      prev[key] = input.value.trim();
      autoSave(question.id, prev);
    });

    row.appendChild(lab);
    row.appendChild(input);
    optionsBox.appendChild(row);
  });
}

function renderClozeMatchingQuestion(question) {
  const keys = question.choices;
  const labels = question.choiceLabels;
  const gaps = Array.isArray(question.clozeGaps) ? question.clozeGaps : [];

  if (!Array.isArray(keys) || keys.length === 0) {
    const p = document.createElement("p");
    p.textContent = "Немає варіантів для цього питання.";
    optionsBox.appendChild(p);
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
    entries.forEach((entry) => {
      const k = entry.key != null ? String(entry.key) : String(entry);
      const txt = entry.text != null ? String(entry.text) : k;
      const opt = document.createElement("option");
      opt.value = k;
      const line = txt.replace(/\s+/g, " ").trim();
      opt.textContent = line.length > 90 ? `${k}  ${line.slice(0, 85)}…` : `${k}  ${line}`;
      select.appendChild(opt);
    });
  }

  if (gaps.length > 0) {
    gaps.forEach((gapKey) => {
      const row = document.createElement("div");
      row.className = "cloze-gap-row";

      const cap = document.createElement("span");
      cap.className = "cloze-gap-label";
      cap.textContent = `Пропуск ${gapKey}: `;

      const select = document.createElement("select");
      select.className = "cloze-select";
      select.name = `answer_${question.id}_${gapKey}`;
      appendOptions(select);

      const saved = answers[question.id];
      const bag =
        typeof saved === "object" && saved !== null && !Array.isArray(saved) ? saved : {};
      if (bag[gapKey] != null && String(bag[gapKey]).trim() !== "") {
        select.value = String(bag[gapKey]);
      }

      select.addEventListener("change", () => {
        const prev =
          typeof answers[question.id] === "object" && answers[question.id] !== null
            ? { ...answers[question.id] }
            : {};
        prev[gapKey] = select.value;
        autoSave(question.id, prev);
      });

      row.appendChild(cap);
      row.appendChild(select);
      optionsBox.appendChild(row);
    });
    return;
  }

  const label = document.createElement("label");
  label.className = "option cloze-select-label";
  label.textContent = "Оберіть відповідь: ";

  const select = document.createElement("select");
  select.className = "cloze-select";
  select.name = `answer_${question.id}`;
  appendOptions(select);

  const saved = answers[question.id];
  if (saved !== undefined && saved !== null && String(saved).trim() !== "") {
    select.value = String(saved);
  }

  select.addEventListener("change", () => {
    autoSave(question.id, select.value);
  });

  label.appendChild(select);
  optionsBox.appendChild(label);
}

function renderSequenceQuestion(question) {
  const items = question.sequenceItems;
  if (!Array.isArray(items) || items.length === 0) {
    const p = document.createElement("p");
    p.textContent = "Немає елементів для впорядкування.";
    optionsBox.appendChild(p);
    return;
  }

  const n = items.length;
  const keys = items.map((it) => it.key);
  const saved = Array.isArray(answers[question.id]) ? answers[question.id] : [];

  for (let pos = 0; pos < n; pos++) {
    const row = document.createElement("div");
    row.className = "cloze-gap-row";

    const cap = document.createElement("span");
    cap.className = "cloze-gap-label";
    cap.textContent = `Позиція ${pos + 1}: `;

    const select = document.createElement("select");
    select.className = "cloze-select";

    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "—";
    select.appendChild(empty);

    items.forEach((it) => {
      const opt = document.createElement("option");
      opt.value = it.key;
      opt.textContent = `${it.key}) ${(it.text || "").replace(/\s+/g, " ").trim().slice(0, 80)}`;
      select.appendChild(opt);
    });

    if (saved[pos] != null && String(saved[pos]).trim() !== "") {
      select.value = String(saved[pos]);
    }

    const posIndex = pos;
    select.addEventListener("change", () => {
      const next = Array.isArray(answers[question.id]) ? [...answers[question.id]] : [];
      while (next.length < n) next.push("");
      next[posIndex] = select.value;
      autoSave(question.id, next);
    });

    row.appendChild(cap);
    row.appendChild(select);
    optionsBox.appendChild(row);
  }
}

function renderMultiSelectQuestion(question) {
  if (!Array.isArray(question.options)) return;

  const keys = question.optionKeys;
  const wrap = document.createElement("div");
  wrap.className = "multi-select-wrap";

  const savedRaw = answers[question.id];
  const savedSet = new Set(
    Array.isArray(savedRaw) ? savedRaw.map((x) => String(x)) : []
  );

  question.options.forEach((optText, index) => {
    const value =
      Array.isArray(keys) && keys[index] != null && keys[index] !== ""
        ? keys[index]
        : optText;

    const label = document.createElement("label");
    label.className = "option multi-opt";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = value;
    cb.checked = savedSet.has(String(value));

    cb.addEventListener("change", () => {
      const cur = new Set(
        Array.isArray(answers[question.id])
          ? answers[question.id].map((x) => String(x))
          : []
      );
      if (cb.checked) {
        cur.add(String(value));
      } else {
        cur.delete(String(value));
      }
      autoSave(question.id, [...cur].sort());
    });

    const mark =
      Array.isArray(keys) && keys[index] != null && keys[index] !== ""
        ? `${keys[index]}) `
        : "";
    label.appendChild(cb);
    label.append(` ${mark}${optText}`);
    wrap.appendChild(label);
  });

  optionsBox.appendChild(wrap);
}

function renderMatchQuestion(question) {
  const wrap = document.createElement("div");

  if (!question.left || !question.right) {
    wrap.textContent = "Некоректні дані для питання типу match";
    optionsBox.appendChild(wrap);
    return;
  }

  question.left.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "match-row";

    const mapKey =
      Array.isArray(question.leftKeys) && question.leftKeys[index]
        ? question.leftKeys[index]
        : item;

    const label = document.createElement("span");
    label.textContent = `${item} → `;

    const select = document.createElement("select");

    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = "-- виберіть --";
    select.appendChild(emptyOption);

    question.right.forEach((rightItem, ri) => {
      const option = document.createElement("option");
      const val =
        Array.isArray(question.rightKeys) && question.rightKeys[ri]
          ? question.rightKeys[ri]
          : rightItem;
      option.value = val;
      option.textContent = `${val}) ${rightItem}`;
      select.appendChild(option);
    });

    const saved = answers[question.id] || {};
    if (saved[mapKey]) {
      select.value = saved[mapKey];
    }

    select.addEventListener("change", () => {
      const currentAnswer =
        typeof answers[question.id] === "object" && answers[question.id] !== null
          ? { ...answers[question.id] }
          : {};

      currentAnswer[mapKey] = select.value;
      autoSave(question.id, currentAnswer);
    });

    row.appendChild(label);
    row.appendChild(select);
    wrap.appendChild(row);
  });

  optionsBox.appendChild(wrap);
}

// ===== SAVE ANSWER =====
function autoSave(questionId, value) {
  answers[questionId] = value;
  saveAnswersToLocal();
  renderNavigation();

  saveQueue = saveQueue.then(async () => {
    try {
      const response = await fetch("/save-answer", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          sessionId: currentSessionId,
          questionId,
          answer: value
        })
      });

      const data = await response.json();

      if (!response.ok || data.success === false) {
        throw new Error(data.message || "Помилка автозбереження");
      }
    } catch (error) {
      console.error("Помилка автозбереження:", error);
    }
  });

  return saveQueue;
}

// ===== NAVIGATION =====
function renderNavigation() {
  navigation.innerHTML = "";

  blockQuestions.forEach((q, index) => {
    const btn = document.createElement("button");
    btn.textContent = index + 1;
    btn.className = "nav-btn";

    if (isAnswered(q)) {
      btn.classList.add("answered");
    } else {
      btn.classList.add("unanswered");
    }

    if (index === currentQuestionIndex) {
      btn.classList.add("active");
    }

    btn.onclick = () => {
      showQuestion(index);
    };

    navigation.appendChild(btn);
  });
}

function isAnswered(question) {
  const value = answers[question.id];

  if (value === undefined || value === null) return false;

  if (typeof value === "string") {
    return value.trim() !== "";
  }

  if (typeof value === "object" && !Array.isArray(value)) {
    if (
      question.type === "cloze_matching" &&
      Array.isArray(question.clozeGaps) &&
      question.clozeGaps.length > 0
    ) {
      return question.clozeGaps.every(
        (g) => value[g] != null && String(value[g]).trim() !== ""
      );
    }
    if (question.type === "match" && Array.isArray(question.leftKeys) && question.leftKeys.length > 0) {
      return question.leftKeys.every(
        (k) => value[k] != null && String(value[k]).trim() !== ""
      );
    }
    if (question.type === "sequence" && Array.isArray(question.sequenceItems)) {
      const n = question.sequenceItems.length;
      if (!Array.isArray(value) || value.length < n) return false;
      return question.sequenceItems.every((_, i) => value[i] != null && String(value[i]).trim() !== "");
    }
    if (question.type === "multi_select") {
      return Array.isArray(value) && value.length > 0;
    }
    if (
      question.type === "structured_open" &&
      Array.isArray(question.subQuestions) &&
      question.subQuestions.length > 0
    ) {
      return question.subQuestions.every(
        (s) => s.key != null && value[String(s.key)] != null && String(value[String(s.key)]).trim() !== ""
      );
    }
    const values = Object.values(value);
    return values.some((v) => String(v).trim() !== "");
  }

  return false;
}

// ===== RESULT RENDER =====
function renderResultScreen(resultData) {
  const subjectStats = resultData.subjectStats || {};
  const subjectEntries = Object.entries(subjectStats);
  const totalScoreFromSubjects = subjectEntries.reduce(
    (sum, [, stats]) => sum + Number(stats?.score || 0),
    0
  );
  const totalScore =
    typeof resultData.totalScore === "number"
      ? resultData.totalScore
      : typeof resultData.scoringBreakdown?.totalScore === "number"
        ? resultData.scoringBreakdown.totalScore
        : totalScoreFromSubjects;

  const subjectsHtml = subjectEntries.length
    ? subjectEntries
        .map(([subject, stats]) => {
          return `
            <div class="subject-result-item" style="border:1px solid #d9d9d9; border-radius:12px; padding:14px 16px; margin-bottom:12px; background:#fff;">
              <div style="font-size:18px; font-weight:700; margin-bottom:8px;">${subject}</div>
              <div style="font-size:17px;">Набрано балів: <strong>${stats.score}</strong></div>
            </div>
          `;
        })
        .join("")
    : `
      <div class="subject-result-item" style="border:1px solid #d9d9d9; border-radius:12px; padding:14px 16px; margin-bottom:12px; background:#fff;">
        <div style="font-size:18px; font-weight:700; margin-bottom:8px;">Результат</div>
        <div style="font-size:17px;">Набрано балів: <strong>${totalScore}</strong></div>
      </div>
    `;

  resultBox.innerHTML = `
    <div class="result-screen" style="max-width:800px; margin:24px auto; padding:20px;">
      <h2 style="margin-bottom:16px;">Результати тестування</h2>

      <div style="border:1px solid #d9d9d9; border-radius:14px; padding:18px; margin-bottom:18px; background:#fff;">
        <p style="margin:6px 0;"><strong>Учень:</strong> ${user.surname || ""} ${user.name || ""}</p>
        ${user.class ? `<p style="margin:6px 0;"><strong>Клас:</strong> ${user.class}</p>` : ""}
      </div>

      <div>
        ${subjectsHtml}
      </div>

      <div style="border:1px solid #d9d9d9; border-radius:14px; padding:18px; margin-top:10px; background:#f8fbff;">
        <p style="margin:0; font-size:18px;"><strong>Загальна кількість балів:</strong> ${totalScore}</p>
      </div>

      <div style="margin-top:22px; display:flex; gap:12px; flex-wrap:wrap;">
        <button id="restartTestBtn" style="padding:12px 20px; border:none; border-radius:10px; cursor:pointer;">
          Почати нове тестування
        </button>
      </div>
    </div>
  `;

  questionBox.style.display = "none";
  navigation.innerHTML = "";
  timerBox.textContent = "Час: завершено";

  if (blockTitle) {
    blockTitle.textContent = "Тестування завершено";
  }

  const restartBtn = document.getElementById("restartTestBtn");
  if (restartBtn) {
    restartBtn.addEventListener("click", () => {
      localStorage.removeItem("user");
      window.location.href = "/index.html";
    });
  }
}

// ===== FINISH BLOCK / SESSION =====
finishBtn.addEventListener("click", async () => {
  if (blockQuestions.length === 0) return;

  const unanswered = blockQuestions.filter((q) => !isAnswered(q)).length;

  let confirmText = "";

  if (currentBlock === 1) {
    confirmText = `Ви впевнені, що хочете завершити блок 1?\n\nНе відповіли на: ${unanswered} питань`;
  } else {
    confirmText = `Ви впевнені, що хочете завершити тестування?\n\nНе відповіли на: ${unanswered} питань`;
  }

  const confirmFinish = confirm(confirmText);
  if (!confirmFinish) return;

  clearInterval(timerInterval);

  try {
    await saveQueue;
  } catch (error) {
    console.error("Помилка очікування черги збереження:", error);
  }

  if (currentBlock === 1) {
    alert("Блок 1 завершено. Переходимо до блоку 2.");
    await loadBlock(2);
    return;
  }

  await finishFullSession();
});

async function finishFullSession() {
  try {
    await saveQueue;

    const finishResponse = await fetch("/finish-session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ sessionId: currentSessionId })
    });

    const finishData = await finishResponse.json();

    if (!finishResponse.ok || finishData.success === false) {
      throw new Error(finishData.message || "Не вдалося завершити тест");
    }

    const resultResponse = await fetch(`/result/${currentSessionId}`);
    const resultData = await resultResponse.json();

    if (!resultResponse.ok || resultData.success === false) {
      throw new Error(resultData.message || "Не вдалося отримати результат");
    }

    clearSessionMeta();
    renderResultScreen(resultData);
  } catch (error) {
    console.error("Помилка завершення тесту:", error);
    // If finish request fails but session was still closed on backend,
    // try loading result once more before showing failure.
    try {
      const resultResponse = await fetch(`/result/${currentSessionId}`);
      const resultData = await resultResponse.json();

      if (resultResponse.ok && resultData.success !== false) {
        clearSessionMeta();
        renderResultScreen(resultData);
        return;
      }
    } catch (resultError) {
      console.error("Помилка резервного отримання результату:", resultError);
    }

    clearSessionMeta();
    alert("Не вдалося завершити тест. Спробуйте увійти ще раз.");
    window.location.href = "/index.html";
  }
}

// ===== TIMER =====
function startTimer(timeLeftFromServer = null) {
  clearInterval(timerInterval);

  let timeLeft =
    typeof timeLeftFromServer === "number" && timeLeftFromServer > 0
      ? timeLeftFromServer
      : blockTime;

  updateTimerText(timeLeft);

  timerInterval = setInterval(async () => {
    timeLeft--;
    updateTimerText(timeLeft);

    if (timeLeft <= 0) {
      clearInterval(timerInterval);
      alert(`Час блоку ${currentBlock} вийшов!`);

      try {
        await saveQueue;
      } catch (error) {
        console.error("Помилка перед завершенням по таймеру:", error);
      }

      if (currentBlock === 1) {
        await loadBlock(2);
      } else {
        await finishFullSession();
      }
    }
  }, 1000);
}

function updateTimerText(seconds) {
  const safeSeconds = Math.max(0, seconds);
  const minutesPart = Math.floor(safeSeconds / 60);
  const secondsPart = safeSeconds % 60;
  timerBox.textContent = `Час: ${minutesPart}:${String(secondsPart).padStart(2, "0")}`;
}

// ===== RESTORE SESSION =====
async function restoreSession() {
  const savedSessionId = localStorage.getItem("currentSessionId");
  if (!savedSessionId) return;

  try {
    currentSessionId = savedSessionId;

    const sessionResponse = await fetch(`/session/${currentSessionId}`);
    const sessionData = await sessionResponse.json();
    const questionsResponse = await fetch(`/questions?sessionId=${currentSessionId}`);
    const questionsData = await questionsResponse.json();
    questions = Array.isArray(questionsData) ? questionsData : [];

    if (!sessionData || !sessionData.session) {
      clearSessionMeta();
      return;
    }

    if (String(sessionData.session.userId) !== String(userId)) {
      clearSessionMeta();
      return;
    }

    if (sessionData.session.status === "finished") {
      clearSessionMeta();
      return;
    }

    if (sessionData.session.electiveSubject) {
      setSelectedSubject(sessionData.session.electiveSubject);
    }

    if (!selectedSubject) {
      const inferredSubject = inferSelectedSubjectFromAnswers(sessionData.answers);
      if (inferredSubject) {
        setSelectedSubject(inferredSubject);
      }
    }

    answers = {
      ...toAnswersObject(sessionData.answers),
      ...toAnswersObject(loadAnswersFromLocal())
    };
    saveAnswersToLocal();

    questionBox.style.display = "block";
    startBtn.style.display = "none";
    if (subjectPicker) {
      subjectPicker.style.display = "none";
    }
    resultBox.innerHTML = "";

    const localBlock = Number(localStorage.getItem("currentBlock")) || 0;
    const serverBlock = Number(sessionData.session.currentBlock) || 1;
    const restoredBlock = localBlock || serverBlock || 1;

    currentBlock = restoredBlock;

    if (blockTitle) {
      blockTitle.textContent = `Блок ${restoredBlock}`;
    }

    await loadBlock(restoredBlock);

    const restoredTimeLeft =
      sessionData.timer && typeof sessionData.timer.timeLeftSeconds === "number"
        ? sessionData.timer.timeLeftSeconds
        : blockTime;

    startTimer(restoredTimeLeft);
  } catch (error) {
    console.error("Помилка відновлення сесії:", error);
    clearSessionMeta();
  }
}

restoreSession();