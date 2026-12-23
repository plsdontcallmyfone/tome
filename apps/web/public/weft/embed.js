/* Shows one part of the tome page when embedded: ?part=graph or ?part=demo. */
(function () {
  var part = new URLSearchParams(location.search).get("part");
  if (!part) return;
  var css = document.createElement("style");
  var common =
    "body>header,body>footer,next-route-announcer{display:none!important}" +
    "html,body{margin:0!important}" +
    "main>section{display:none!important}";
  css.textContent =
    part === "graph"
      ? common +
        "main>section#top{display:block!important;padding-top:24px!important;border:0!important}" +
        "#top>div:first-of-type{display:none!important}" +
        "#top>div:nth-of-type(2){margin-top:0!important}"
      : common + "main>section#demo{display:block!important;border-top:0!important}";
  document.head.appendChild(css);

  var last = 0;
  function report() {
    var h = document.documentElement.scrollHeight;
    var main = document.querySelector("main");
    if (main) h = Math.ceil(main.getBoundingClientRect().height);
    if (h !== last) {
      last = h;
      parent.postMessage({ weftEmbed: part, height: h }, "*");
    }
  }
  function start() {
    report();
    new ResizeObserver(report).observe(document.body);
    setInterval(report, 1000);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  // tome's smooth-scroll library swallows wheel/touch input. In an embed the
  // page itself never scrolls, so keep those events from reaching it and let
  // the browser chain the scroll to the host page natively.
  ["wheel", "touchstart", "touchmove"].forEach(function (type) {
    addEventListener(type, function (e) { e.stopImmediatePropagation(); }, { capture: true, passive: true });
  });
  document.documentElement.style.setProperty("overscroll-behavior", "auto", "important");
})();
