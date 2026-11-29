/* Clickjacking guard: never show the login inside another site's frame. (GitHub Pages can't send the
   X-Frame-Options / frame-ancestors headers that would normally do this.) */
if (window.top !== window.self) {
  document.documentElement.style.display = 'none';
  try { window.top.location.replace(window.self.location.href); } catch (e) {}
}

/* The chosen look ("original" unless Blue Archive was picked), before first paint. */
(function () {
  var look = 'original';
  try { if (JSON.parse(localStorage.getItem('nk.look')) === 'archive') look = 'archive'; } catch (e) {}
  document.documentElement.setAttribute('data-look', look);
})();

/* Applies the saved theme before first paint, so there's no flash of the wrong colours. */
(function () {
  try {
    var p = JSON.parse(localStorage.getItem('nk.theme') || '{}') || {};
    var known = { vault: 1, midnight: 1, graphite: 1, ivory: 1, tide: 1, paper: 1 };
    var t = known[p.theme] ? p.theme : 'vault';
    if (p.followSystem) {
      var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      t = dark ? (known[p.darkTheme] ? p.darkTheme : 'vault') : (known[p.lightTheme] ? p.lightTheme : 'ivory');
    }
    var root = document.documentElement;
    root.setAttribute('data-theme', t);
    if (p.density === 'compact') root.setAttribute('data-density', 'compact');
    if (p.accent && /^#[0-9a-f]{6}$/i.test(p.accent)) root.style.setProperty('--accent', p.accent);
  } catch (e) {}
})();
