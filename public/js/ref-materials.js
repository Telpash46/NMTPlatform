/**
 * Масштаб контенту довідкових матеріалів + межі кнопок +/-.
 */
(function () {
  const scaler = document.getElementById("refMaterialsScaler");
  const btnOut = document.getElementById("refZoomOut");
  const btnIn = document.getElementById("refZoomIn");
  if (!scaler || !btnOut || !btnIn) return;

  const MIN = 0.5;
  const MAX = 2.5;
  const STEP = 0.1;
  let scale = 1;

  function apply() {
    scaler.style.transform = "scale(" + scale + ")";
    btnOut.disabled = scale <= MIN + 1e-6;
    btnIn.disabled = scale >= MAX - 1e-6;
  }

  btnIn.addEventListener("click", function () {
    scale = Math.min(MAX, Math.round((scale + STEP) * 100) / 100);
    apply();
  });

  btnOut.addEventListener("click", function () {
    scale = Math.max(MIN, Math.round((scale - STEP) * 100) / 100);
    apply();
  });

  apply();
})();
