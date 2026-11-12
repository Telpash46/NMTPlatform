/* Перемикач мови (українська / англійська) для сторінок /policy та /tos.
   Пріоритет: ?lang=uk|en в адресі → збережений вибір → українська. */
(function () {
  var KEY = "nmt-legal-lang";
  var LANGS = ["uk", "en"];
  var root = document.documentElement;

  function valid(v) {
    return LANGS.indexOf(v) !== -1 ? v : "";
  }

  function fromUrl() {
    try {
      return valid((new URLSearchParams(location.search).get("lang") || "").toLowerCase());
    } catch (e) {
      return "";
    }
  }

  function fromStorage() {
    try {
      return valid(localStorage.getItem(KEY) || "");
    } catch (e) {
      return "";
    }
  }

  function apply(lang) {
    root.setAttribute("data-lang", lang);
    root.setAttribute("lang", lang);
    var title = root.getAttribute("data-title-" + lang);
    if (title) document.title = title;
    var buttons = document.querySelectorAll(".lang-switch button[data-set-lang]");
    for (var i = 0; i < buttons.length; i++) {
      var on = buttons[i].getAttribute("data-set-lang") === lang;
      buttons[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function choose(lang) {
    apply(lang);
    try {
      localStorage.setItem(KEY, lang);
    } catch (e) {}
    // Адреса з ?lang=… — щоб посиланням можна було поділитися в потрібній мові
    try {
      var url = new URL(location.href);
      url.searchParams.set("lang", lang);
      history.replaceState(null, "", url);
    } catch (e) {}
  }

  // Мову виставляємо одразу (скрипт у <head>), щоб текст не «блимав» іншою мовою
  var current = fromUrl() || fromStorage() || "uk";
  apply(current);

  document.addEventListener("DOMContentLoaded", function () {
    apply(current);
    document.addEventListener("click", function (e) {
      var btn = e.target.closest && e.target.closest(".lang-switch button[data-set-lang]");
      if (!btn) return;
      var lang = valid(btn.getAttribute("data-set-lang"));
      if (lang) choose(lang);
    });
  });
})();
