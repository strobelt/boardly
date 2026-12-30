(function () {
  try {
    var stored = localStorage.getItem("boardle-theme") || localStorage.getItem("boardly-theme");
    var dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    var resolved = stored === "light" || stored === "dark"
      ? stored
      : (dark ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", resolved);
  } catch (e) {
    document.documentElement.setAttribute("data-theme", "light");
  }
})();
