// Site-wide notice: ultmacro.xyz is no longer an official Ultimate Macro site.
// Loaded first in <head> on every page. It hides the page underneath and shows
// only this notice. Remove the script tag (or this file) to restore the site.
(function () {
  'use strict';
  if (window.__umOfficialNotice) return;
  window.__umOfficialNotice = true;

  var DISCORD_URL = 'https://discord.gg/ultmacro';
  var ID = 'um-official-notice';
  var root = document.documentElement;
  root.classList.add('um-notice-lock');

  var css =
    'html.um-notice-lock,html.um-notice-lock body{overflow:hidden!important;background:#0b0714!important}' +
    'html.um-notice-lock body>*:not(#' + ID + '){display:none!important}' +
    'html.um-notice-lock>*:not(head):not(body){display:none!important}' +
    '#' + ID + '{position:fixed;inset:0;z-index:2147483647;display:flex!important;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;' +
    'background:radial-gradient(1200px 600px at 50% -10%,rgba(139,92,246,.35),transparent 60%),#0b0714;' +
    'font-family:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#f5f3ff;-webkit-font-smoothing:antialiased}' +
    '#' + ID + ' *{box-sizing:border-box}' +
    '#' + ID + ' .um-card{width:100%;max-width:480px;background:#140d24;border:1px solid rgba(167,139,250,.35);border-radius:16px;padding:32px 28px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.55),0 0 0 1px rgba(139,92,246,.08)}' +
    '#' + ID + ' .um-icon{width:52px;height:52px;margin:0 auto 18px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(139,92,246,.18);color:#c4b5fd;font-size:28px;font-weight:700;line-height:1}' +
    '#' + ID + ' h1{margin:0 0 12px;font-size:22px;line-height:1.3;font-weight:700;color:#fff}' +
    '#' + ID + ' p{margin:0 0 24px;font-size:15px;line-height:1.6;color:#c9c2e0}' +
    '#' + ID + ' a.um-btn{display:inline-block;padding:12px 22px;border-radius:10px;background:#7c3aed;color:#fff;text-decoration:none;font-weight:600;font-size:15px;transition:background .15s}' +
    '#' + ID + ' a.um-btn:hover,#' + ID + ' a.um-btn:focus-visible{background:#8b5cf6;outline:none}' +
    '#' + ID + ' .um-link{display:block;margin-top:14px;font-size:13px;color:#a78bfa}';

  var style = document.createElement('style');
  style.id = ID + '-style';
  style.textContent = css;
  (document.head || root).appendChild(style);

  function show() {
    if (document.getElementById(ID) || !document.body) return;
    var el = document.createElement('div');
    el.id = ID;
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', ID + '-title');
    el.setAttribute('aria-describedby', ID + '-desc');
    el.innerHTML =
      '<div class="um-card">' +
      '<div class="um-icon" aria-hidden="true">!</div>' +
      '<h1 id="' + ID + '-title">This is no longer an official site for Ultimate Macro</h1>' +
      '<p id="' + ID + '-desc">Join the Discord for more info.</p>' +
      '<a class="um-btn" href="' + DISCORD_URL + '" target="_blank" rel="noopener">Join the Discord</a>' +
      '<span class="um-link">discord.gg/ultmacro</span>' +
      '</div>';
    document.body.appendChild(el);
    var btn = el.querySelector('a');
    if (btn) try { btn.focus({ preventScroll: true }); } catch (e) {}
  }

  if (document.body) show();
  else document.addEventListener('DOMContentLoaded', show);

  // Pages that rebuild <body> at runtime still get the notice back.
  new MutationObserver(function () { if (document.body && !document.getElementById(ID)) show(); })
    .observe(root, { childList: true, subtree: true });
})();
