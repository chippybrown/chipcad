/* ChipCAD Feedback button (CC-172) — self-contained; injects its own scoped CSS.
   Veda (veda.cormeg.com Mind Space API) requires a bot key / sign-in and sends no CORS
   headers, so the browser cannot post there directly without exposing a secret.
   Default flow: save to localStorage log + offer Copy / GitHub Issue / Open Veda.
   If a browser-callable endpoint URL is set (modal "Endpoint" setting), POST JSON to it. */
(function () {
  'use strict';
  if (window.__ccFeedback) return; window.__ccFeedback = true;
  var LS_LOG = 'chipcad_feedback_log', LS_NAME = 'chipcad_feedback_contact', LS_EP = 'chipcad_feedback_endpoint';
  var GH_NEW = 'https://github.com/chippybrown/chipcad/issues/new';
  var VEDA = 'https://veda.cormeg.com/mindspace/';
  var CATS = ['Bug / Data Problem', 'Enhancement', 'Question', 'Other'];

  var css = '' +
  '#cc-fb-btn svg{display:block}' +
  '#cc-fb-back{position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:100000;display:flex;align-items:flex-start;justify-content:center;padding:48px 12px;overflow:auto}' +
  '#cc-fb-back[hidden]{display:none}' +
  '#cc-fb-modal{background:var(--panel,#1e293b);color:var(--text,#f1f5f9);border:1px solid var(--border,#cbd5e1);border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.3);width:min(440px,100%);font:13px/1.4 system-ui,-apple-system,Segoe UI,sans-serif}' +
  '#cc-fb-modal *{box-sizing:border-box}' +
  '.cc-fb-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--border,#e2e8f0);font-weight:600;font-size:14px}' +
  '.cc-fb-x{border:0;background:none;font-size:20px;line-height:1;cursor:pointer;color:inherit;opacity:.8}' +
  '#cc-fb-modal input::placeholder,#cc-fb-modal textarea::placeholder{color:var(--muted,#94a3b8);opacity:1}' +
  '.cc-fb-body{padding:12px 14px;display:flex;flex-direction:column;gap:9px}' +
  '.cc-fb-pills{display:flex;flex-wrap:wrap;gap:6px}' +
  '.cc-fb-pill{border:1px solid var(--border,#cbd5e1);background:transparent;color:inherit;border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer}' +
  '.cc-fb-pill[aria-pressed="true"]{background:#2563eb;border-color:#2563eb;color:#fff}' +
  '#cc-fb-modal label{font-size:11.5px;font-weight:600;opacity:.8;display:block;margin-bottom:2px}' +
  '#cc-fb-modal input[type=text],#cc-fb-modal input[type=url],#cc-fb-modal textarea{width:100%;border:1px solid var(--border,#cbd5e1);border-radius:6px;padding:6px 8px;font:inherit;background:var(--bg,rgba(15,23,42,.35));color:inherit}' +
  '#cc-fb-modal textarea{min-height:84px;resize:vertical}' +
  '#cc-fb-modal details{border:1px solid var(--border,#e2e8f0);border-radius:6px;padding:5px 8px;font-size:11.5px}' +
  '#cc-fb-modal summary{cursor:pointer;font-weight:600;opacity:.85}' +
  '#cc-fb-ctx{margin:6px 0 0;white-space:pre-wrap;word-break:break-word;font:11px/1.35 ui-monospace,Menlo,Consolas,monospace;max-height:150px;overflow:auto}' +
  '.cc-fb-foot{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid var(--border,#e2e8f0);flex-wrap:wrap}' +
  '.cc-fb-foot .sp{flex:1}' +
  '.cc-fb-b{border:1px solid var(--border,#cbd5e1);background:transparent;color:inherit;border-radius:6px;padding:5px 11px;font:inherit;cursor:pointer}' +
  '.cc-fb-b.pri{background:#2563eb;border-color:#2563eb;color:#fff;font-weight:600}' +
  '#cc-fb-status{font-size:12px;padding:0 14px 10px}' +
  '#cc-fb-status:empty{display:none}' +
  '#cc-fb-status .cc-fb-b{padding:2px 8px;font-size:11.5px;margin:4px 4px 0 0}' +
  '#cc-fb-toast{position:fixed;right:16px;top:56px;z-index:100001;background:#0f172a;color:#fff;padding:8px 12px;border-radius:8px;font:12.5px system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.3)}';
  var st = document.createElement('style'); st.id = 'cc-feedback-style'; st.textContent = css; document.head.appendChild(st);

  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { return null; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function txt(el) { return el ? (el.textContent || '').trim().replace(/\s+/g, ' ') : ''; }

  function capture() {
    var c = {};
    c.project = (document.title || '').replace(/\s*[—-]\s*ChipCAD\s*$/, '').trim() || 'Untitled';
    var modes = [];
    var on = function (sel) { var b = document.querySelector(sel); return b && (b.getAttribute('aria-pressed') === 'true' || b.classList.contains('active') || b.classList.contains('on')); };
    if (on('#btn-interact')) modes.push('Interact');
    if (on('#btn-explode') || document.body.classList.contains('explode-on')) modes.push('Explode');
    if (document.body.classList.contains('cc143-walkthrough-on')) modes.push('Watch It Build');
    if (document.body.classList.contains('sheets-open') || (document.getElementById('sheets-view') && !document.getElementById('sheets-view').classList.contains('hidden'))) modes.push('Drawing Sheet');
    var dm = document.querySelector('.seg-btn.active[data-dmode]'); if (dm) modes.push('Display: ' + txt(dm));
    c.mode = modes.join(', ') || 'Build';
    var row = document.querySelector('.part-row.selected');
    if (row) { c.selectedPart = txt(row.querySelector('.part-name') || row); c.selectedPartId = row.dataset.partId || row.dataset.key || ''; }
    var sc = document.querySelector('#cvp-scenes-body .active, #cvp-scenes-body .selected, #cvp-scenes-body .current');
    if (sc) c.savedScene = txt(sc);
    var app = document.querySelector('script[src*="/app.js?v="]');
    c.version = app ? (app.getAttribute('src').split('v=')[1] || '') : '';
    c.viewport = window.innerWidth + 'x' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x';
    c.url = location.href;
    c.userAgent = navigator.userAgent;
    c.timestamp = new Date().toISOString();
    return c;
  }
  function ctxText(c) {
    return Object.keys(c).map(function (k) { return k + ': ' + c[k]; }).join('\n');
  }
  function reportText(f) {
    return '[' + f.category + '] ' + f.title + '\n\n' + f.details + (f.contact ? '\n\nFrom: ' + f.contact : '') + '\n\n--- ChipCAD context ---\n' + ctxText(f.context);
  }
  function toast(msg) {
    var t = document.getElementById('cc-fb-toast'); if (t) t.remove();
    t = document.createElement('div'); t.id = 'cc-fb-toast'; t.textContent = msg; document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3500);
  }
  function copyText(s) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(s);
    return new Promise(function (res, rej) { var a = document.createElement('textarea'); a.value = s; document.body.appendChild(a); a.select(); try { document.execCommand('copy') ? res() : rej(); } catch (e) { rej(e); } a.remove(); });
  }

  var back, cat = CATS[0], ctx = null;
  function build() {
    back = document.createElement('div'); back.id = 'cc-fb-back'; back.hidden = true;
    back.innerHTML = '<div id="cc-fb-modal" role="dialog" aria-modal="true" aria-labelledby="cc-fb-title">' +
      '<div class="cc-fb-head"><span id="cc-fb-title">💬 Send Feedback</span><button type="button" class="cc-fb-x" aria-label="Close">&times;</button></div>' +
      '<div class="cc-fb-body">' +
        '<div class="cc-fb-pills" role="group" aria-label="Category">' + CATS.map(function (k, i) { return '<button type="button" class="cc-fb-pill" data-cat="' + esc(k) + '" aria-pressed="' + (i === 0) + '">' + esc(k) + '</button>'; }).join('') + '</div>' +
        '<div><label for="cc-fb-t">Title</label><input type="text" id="cc-fb-t" maxlength="140" placeholder="Short summary"></div>' +
        '<div><label for="cc-fb-d">Details</label><textarea id="cc-fb-d" placeholder="What happened, or what would you like to see?"></textarea></div>' +
        '<div><label for="cc-fb-n">Name / contact (optional)</label><input type="text" id="cc-fb-n" placeholder="So we can follow up"></div>' +
        '<details><summary>Included context (auto-captured)</summary><pre id="cc-fb-ctx"></pre></details>' +
        '<details><summary>Endpoint (optional)</summary><div style="margin-top:6px"><label for="cc-fb-ep">Feedback endpoint URL — leave blank to save locally</label><input type="url" id="cc-fb-ep" placeholder="https://… (browser-callable, no key required)"></div></details>' +
      '</div>' +
      '<div id="cc-fb-status"></div>' +
      '<div class="cc-fb-foot"><button type="button" class="cc-fb-b" id="cc-fb-log" title="Show feedback saved in this browser">Saved log</button><span class="sp"></span>' +
        '<button type="button" class="cc-fb-b" id="cc-fb-cancel">Cancel</button><button type="button" class="cc-fb-b pri" id="cc-fb-send">Submit</button></div>' +
    '</div>';
    document.body.appendChild(back);
    back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
    back.querySelector('.cc-fb-x').onclick = close;
    back.querySelector('#cc-fb-cancel').onclick = close;
    back.querySelectorAll('.cc-fb-pill').forEach(function (p) { p.onclick = function () { cat = p.dataset.cat; back.querySelectorAll('.cc-fb-pill').forEach(function (q) { q.setAttribute('aria-pressed', q === p); }); }; });
    back.querySelector('#cc-fb-send').onclick = submit;
    back.querySelector('#cc-fb-log').onclick = showLog;
    back.querySelector('#cc-fb-ep').onchange = function (e) { var v = e.target.value.trim(); ls(LS_EP, v || null); };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && back && !back.hidden) { e.stopPropagation(); close(); } }, true);
  }
  function open() {
    if (!back) build();
    ctx = capture();
    back.querySelector('#cc-fb-ctx').textContent = ctxText(ctx);
    back.querySelector('#cc-fb-n').value = ls(LS_NAME) || '';
    back.querySelector('#cc-fb-ep').value = ls(LS_EP) || '';
    back.querySelector('#cc-fb-status').innerHTML = '';
    back.hidden = false;
    setTimeout(function () { back.querySelector('#cc-fb-t').focus(); }, 0);
  }
  function close() { if (back) back.hidden = true; }
  function logGet() { try { return JSON.parse(ls(LS_LOG) || '[]') || []; } catch (_) { return []; } }
  function logAdd(f) { var l = logGet(); l.push(f); try { ls(LS_LOG, JSON.stringify(l.slice(-200))); } catch (_) {} }

  function fallbackHtml(f, why) {
    var body = reportText(f);
    var gh = GH_NEW + '?title=' + encodeURIComponent('[ChipCAD feedback] [' + f.category + '] ' + f.title) + '&body=' + encodeURIComponent(body);
    return '<div>' + esc(why) + ' Saved in this browser’s feedback log.</div>' +
      '<button type="button" class="cc-fb-b" data-act="copy">Copy feedback</button>' +
      '<a class="cc-fb-b" style="text-decoration:none;display:inline-block" target="_blank" rel="noopener" href="' + esc(gh) + '">Open GitHub Issue</a>' +
      '<a class="cc-fb-b" style="text-decoration:none;display:inline-block" target="_blank" rel="noopener" href="' + VEDA + '">Open on Veda</a>';
  }
  function showStatus(html, f) {
    var s = back.querySelector('#cc-fb-status'); s.innerHTML = html;
    var cp = s.querySelector('[data-act="copy"]'); if (cp && f) cp.onclick = function () { copyText(reportText(f)).then(function () { toast('Feedback copied'); }, function () { toast('Copy failed'); }); };
  }
  function showLog() {
    var l = logGet();
    if (!l.length) { showStatus('<div>No saved feedback yet.</div>'); return; }
    showStatus('<div>' + l.length + ' saved item(s) in this browser. <button type="button" class="cc-fb-b" data-act="copylog">Copy all</button></div>');
    back.querySelector('[data-act="copylog"]').onclick = function () { copyText(l.map(function (f, i) { return '#' + (i + 1) + ' ' + (f.sent ? '(sent) ' : '') + reportText(f); }).join('\n\n========\n\n')).then(function () { toast('Feedback log copied'); }); };
  }
  function submit() {
    var title = back.querySelector('#cc-fb-t').value.trim(), details = back.querySelector('#cc-fb-d').value.trim(), contact = back.querySelector('#cc-fb-n').value.trim();
    if (!title && !details) { showStatus('<div>Please add a title or details.</div>'); return; }
    if (contact) ls(LS_NAME, contact);
    var f = { id: 'fb-' + Date.now().toString(36), source: 'chipcad', category: cat, title: title || details.slice(0, 80), details: details, contact: contact, context: ctx || capture(), sent: false };
    var ep = (ls(LS_EP) || '').trim();
    var done = function (sent, why) {
      f.sent = sent; logAdd(f);
      if (sent) { showStatus('<div>✅ Thanks! Feedback sent.</div>'); toast('Feedback sent'); }
      else showStatus(fallbackHtml(f, why), f);
      back.querySelector('#cc-fb-t').value = ''; back.querySelector('#cc-fb-d').value = '';
    };
    if (!ep) { done(false, 'No direct feedback endpoint is configured.'); return; }
    showStatus('<div>Sending…</div>');
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var to = setTimeout(function () { if (ctl) ctl.abort(); }, 8000);
    fetch(ep, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f), signal: ctl ? ctl.signal : undefined })
      .then(function (r) { clearTimeout(to); done(r.ok, r.ok ? '' : 'Endpoint returned HTTP ' + r.status + '.'); })
      .catch(function () { clearTimeout(to); done(false, 'Could not reach the endpoint (offline, blocked, or CORS).'); });
  }

  function mount() {
    if (document.getElementById('cc-fb-btn')) return;
    var gear = document.getElementById('btn-settings');
    var b = document.createElement('button');
    b.id = 'cc-fb-btn'; b.type = 'button'; b.className = 'tb-btn icon-only-btn'; b.title = 'Send Feedback'; b.setAttribute('aria-label', 'Send Feedback');
    b.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
    b.onclick = open;
    var wrap = gear && gear.closest('.settings-wrap');
    if (wrap && wrap.parentNode) wrap.parentNode.insertBefore(b, wrap);
    else { var g = document.querySelector('.prefs-group') || document.body; g.appendChild(b); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.ChipCADFeedback = { open: open, capture: capture };
})();
