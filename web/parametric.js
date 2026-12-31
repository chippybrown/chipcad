// CC-138: Parametric rebuild engine.
// Projects may declare scene_meta.v014.parametricBindings:
//   {
//     fields:  [ { part: "part_1", path: ["base","height"], expr: "cabinet_height" },
//                { part: "part_78", path: ["steps",3,"face_point",2], expr: "..." }, ... ],
//     derived: { name: "expr", ... }            (optional helper variables)
//     joints:  { "<joint key>": { distanceMm: "expr" }, ... }   (scene_meta.joints)
//     dims:    [ { id, p1:[ex,ey,ez], p2:[ex,ey,ez] }, ... ]    (scene_meta.placedDims endpoints)
//     limits:  { name: [minExpr, maxExpr], ... }                  (optional validation)
//   }
// Whenever a global parameter changes (Parameters HUD, Configuration preset, or a viewport
// dimension pill bound with placedDims[].paramName), every binding is re-evaluated with
// evalParamExpressionSync() and the updated project is applied atomically through
// POST /api/project/load (one undo step).
import { evalParamExpressionSync } from '/v014.js';

const P = {
  busy: false,
  pending: null,
};

function meta() {
  const C = window.ChipCAD;
  const st = C && C.getState ? C.getState() : null;
  return st && st.scene_meta && typeof st.scene_meta === 'object' ? st.scene_meta : null;
}
function bindingsOf(m) {
  const b = m && m.v014 && m.v014.parametricBindings;
  return b && typeof b === 'object' ? b : null;
}
function toast(msg, err = false) { try { window.ChipCAD?.showToast?.(msg, err); } catch (_) {} }

function paramValues(v014, overrides = null) {
  const vars = {};
  const list = (v014 && Array.isArray(v014.parameters)) ? v014.parameters : [];
  for (const p of list) {
    if (!p || !p.name) continue;
    const v = evalParamExpressionSync(p.expr, vars);
    if (Number.isFinite(v)) vars[p.name] = v;
  }
  if (overrides) for (const [k, v] of Object.entries(overrides)) vars[k] = v;
  return vars;
}

function ev(expr, vars) {
  if (typeof expr === 'number') return expr;
  const v = evalParamExpressionSync(String(expr), vars);
  return v;
}

function fmtExpr(mm) {
  return String(Number(mm.toFixed(6))) + 'mm';
}

async function fetchProject() {
  const r = await fetch('/api/project/save', { cache: 'no-store' });
  if (!r.ok) throw new Error('Could not read project (' + r.status + ')');
  return await r.json();
}

function setPath(obj, path, value) {
  let t = obj;
  for (let i = 0; i < path.length - 1; i++) {
    if (t == null) return false;
    t = t[path[i]];
  }
  if (t == null) return false;
  t[path[path.length - 1]] = value;
  return true;
}

// Apply bindings to a saved project object in place. Returns list of problems.
function applyBindings(proj, vars) {
  const problems = [];
  const sm = proj.scene_meta && typeof proj.scene_meta === 'object' ? proj.scene_meta : (proj.scene_meta = {});
  const b = bindingsOf(sm);
  if (!b) return problems;
  const env = { ...vars };
  if (b.derived && typeof b.derived === 'object') {
    for (const [k, e] of Object.entries(b.derived)) {
      const v = ev(e, env);
      if (Number.isFinite(v)) env[k] = v; else problems.push('derived ' + k);
    }
  }
  const parts = new Map((proj.parts || []).map(p => [p.id, p]));
  for (const f of b.fields || []) {
    const p = parts.get(f.part);
    if (!p) { problems.push('missing part ' + f.part); continue; }
    const v = ev(f.expr, env);
    if (!Number.isFinite(v)) { problems.push('bad expr ' + f.expr); continue; }
    if (!setPath(p, f.path, v)) problems.push('bad path ' + f.part + ' ' + JSON.stringify(f.path));
  }
  if (b.joints && sm.joints) {
    for (const [k, spec] of Object.entries(b.joints)) {
      const j = sm.joints[k];
      if (!j || !spec) continue;
      for (const [prop, e] of Object.entries(spec)) {
        const v = ev(e, env);
        if (Number.isFinite(v)) j[prop] = v;
      }
    }
  }
  if (Array.isArray(b.dims) && Array.isArray(sm.placedDims)) {
    for (const d of b.dims) {
      const pd = sm.placedDims.find(x => x && x.id === d.id);
      if (!pd) continue;
      for (const key of ['p1', 'p2']) {
        if (Array.isArray(d[key]) && d[key].length === 3) {
          const vals = d[key].map(e => ev(e, env));
          if (vals.every(Number.isFinite)) pd[key] = vals;
        }
      }
      pd.a1n = null; pd.a2n = null; // param dims use explicit endpoints, never bbox-normalized anchors
    }
  }
  // store evaluated values alongside expressions
  if (sm.v014 && Array.isArray(sm.v014.parameters)) {
    for (const p of sm.v014.parameters) if (p && p.name in vars) p.value = vars[p.name];
  }
  return problems;
}

function checkLimits(b, vars) {
  if (!b || !b.limits) return null;
  for (const [name, lim] of Object.entries(b.limits)) {
    if (!(name in vars) || !Array.isArray(lim)) continue;
    const lo = lim[0] == null ? -Infinity : ev(lim[0], vars);
    const hi = lim[1] == null ? Infinity : ev(lim[1], vars);
    if (Number.isFinite(lo) && vars[name] < lo - 1e-6) return name + ' is too small for this cabinet.';
    if (Number.isFinite(hi) && vars[name] > hi + 1e-6) return name + ' is too large for this cabinet.';
  }
  return null;
}

async function postProject(proj) {
  const r = await fetch('/api/project/load', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error((data && data.error) || ('Rebuild failed (' + r.status + ')'));
  return data;
}

async function postPreview(proj) {
  const r = await fetch('/api/project/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proj) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error((data && data.error) || ('Preview failed (' + r.status + ')'));
  return data;
}

const Live = {
  active: false,
  proj: null,
  startJson: '',
  timer: 0,
  pending: null,
  inflight: null,
  throttleMs: 90,
};

function applyParamValues(proj, values, opts = {}) {
  const sm = proj.scene_meta && typeof proj.scene_meta === 'object' ? proj.scene_meta : (proj.scene_meta = {});
  if (!sm.v014 || typeof sm.v014 !== 'object') sm.v014 = {};
  const v014 = sm.v014;
  if (!Array.isArray(v014.parameters)) v014.parameters = [];
  for (const [name, mm] of Object.entries(values || {})) {
    let p = v014.parameters.find(x => x && x.name === name);
    const expr = (opts.exprs && opts.exprs[name]) ? String(opts.exprs[name]) : fmtExpr(mm);
    if (!p) { p = { name, expr, value: mm }; v014.parameters.push(p); }
    else { p.expr = expr; p.value = mm; }
  }
  if (opts.config) v014.activeConfig = opts.config;
  const vars = paramValues(v014);
  for (const [name, mm] of Object.entries(values || {})) vars[name] = mm;
  const b = bindingsOf(sm);
  const lim = checkLimits(b, vars);
  if (lim) return { ok: false, error: lim };
  if (b) {
    const problems = applyBindings(proj, vars);
    if (problems.length) console.warn('[parametric] binding problems', problems);
  } else if (sm.v014 && Array.isArray(sm.v014.parameters)) {
    for (const p of sm.v014.parameters) if (p && p.name in vars) p.value = vars[p.name];
  }
  return { ok: true };
}

let liveStart = null;
async function beginLiveEdit() {
  if (Live.active && Live.proj) return true;
  if (liveStart) return liveStart;
  liveStart = (async () => {
    try {
      Live.proj = await fetchProject();
      Live.startJson = JSON.stringify(Live.proj);
      Live.active = true;
      Live.pending = null;
      return true;
    } catch (e) {
      toast(String(e && e.message || e), true);
      return false;
    } finally {
      liveStart = null;
    }
  })();
  return liveStart;
}

function previewParameters(values, opts = {}) {
  if (!Live.active || !Live.proj) return;
  Live.pending = { values: { ...(Live.pending?.values || {}), ...(values || {}) }, opts: { ...(Live.pending?.opts || {}), ...opts } };
  if (Live.timer) return;
  Live.timer = setTimeout(() => { Live.timer = 0; flushPreview(); }, opts.throttleMs ?? Live.throttleMs);
}

async function flushPreview() {
  if (!Live.active || !Live.proj) return;
  if (Live.inflight) {
    Live.timer = setTimeout(() => { Live.timer = 0; flushPreview(); }, Live.throttleMs);
    return;
  }
  const job = Live.pending;
  Live.pending = null;
  if (!job) return;
  const applied = applyParamValues(Live.proj, job.values, job.opts || {});
  if (!applied.ok) { toast(applied.error, true); return; }
  Live.inflight = postPreview(Live.proj).then((st) => {
    refreshUi(st);
  }).catch((e) => {
    console.error('[parametric preview]', e);
  }).finally(() => {
    Live.inflight = null;
    if (Live.pending) {
      Live.timer = setTimeout(() => { Live.timer = 0; flushPreview(); }, Live.throttleMs);
    }
  });
  await Live.inflight;
}

async function commitLiveEdit(opts = {}) {
  if (Live.timer) { clearTimeout(Live.timer); Live.timer = 0; }
  if (Live.inflight) { try { await Live.inflight; } catch (_) {} }
  if (Live.pending && Live.proj) {
    const job = Live.pending;
    Live.pending = null;
    const applied = applyParamValues(Live.proj, job.values, job.opts || {});
    if (!applied.ok) { toast(applied.error, true); }
  }
  const proj = Live.proj;
  const startJson = Live.startJson;
  Live.active = false;
  Live.proj = null;
  Live.startJson = '';
  Live.pending = null;
  if (!proj) return false;
  if (JSON.stringify(proj) === startJson) {
    try {
      const st = await fetch('/api/state', { cache: 'no-store' }).then(r => r.json());
      refreshUi(st);
    } catch (_) {}
    return true;
  }
  try {
    const st = await postProject(proj);
    refreshUi(st);
    if (opts.toast !== false) toast('Parameter updated');
    return true;
  } catch (e) {
    console.error('[parametric commit]', e);
    toast(String(e && e.message || e), true);
    try {
      const st = await fetch('/api/state', { cache: 'no-store' }).then(r => r.json());
      refreshUi(st);
    } catch (_) {}
    return false;
  }
}

function liveEditActive() { return !!Live.active; }

function refreshUi(st) {
  const C = window.ChipCAD;
  if (st && C && C.applyState) C.applyState(st);
  try { C?.reloadPlacedDims?.(); } catch (_) {}
  try { C?.refreshDimensions?.(); } catch (_) {}
  try { window.ChipCADInteract?.syncFromState?.(); } catch (_) {}
}

/**
 * Set one or more global parameters and rebuild the model.
 * values: { name: numberMm }
 * opts.exprs: optional { name: expressionString } to store instead of a plain mm literal
 * opts.config: optional configuration name to mark active
 */
async function setParameters(values, opts = {}) {
  if (P.busy) {
    if (P.pending) {
      P.pending = [{ ...P.pending[0], ...(values || {}) }, { ...P.pending[1], ...opts, exprs: { ...(P.pending[1]?.exprs || {}), ...(opts?.exprs || {}) } }];
    } else {
      P.pending = [{ ...(values || {}) }, { ...opts }];
    }
    return true;
  }
  P.busy = true;
  try {
    const proj = await fetchProject();
    const sm = proj.scene_meta && typeof proj.scene_meta === 'object' ? proj.scene_meta : (proj.scene_meta = {});
    if (!sm.v014 || typeof sm.v014 !== 'object') sm.v014 = {};
    const v014 = sm.v014;
    if (!Array.isArray(v014.parameters)) v014.parameters = [];
    for (const [name, mm] of Object.entries(values || {})) {
      let p = v014.parameters.find(x => x && x.name === name);
      const expr = (opts.exprs && opts.exprs[name]) ? String(opts.exprs[name]) : fmtExpr(mm);
      if (!p) { p = { name, expr, value: mm }; v014.parameters.push(p); }
      else p.expr = expr;
    }
    if (opts.config) v014.activeConfig = opts.config;
    const vars = paramValues(v014);
    for (const [name, mm] of Object.entries(values || {})) vars[name] = mm;
    const b = bindingsOf(sm);
    const lim = checkLimits(b, vars);
    if (lim) { toast(lim, true); return false; }
    if (b) {
      const problems = applyBindings(proj, vars);
      if (problems.length) console.warn('[parametric] binding problems', problems);
    }
    const st = await postProject(proj);
    refreshUi(st);
    if (opts.toast !== false) {
      const txt = Object.entries(values || {}).map(([k, v]) => k + ' = ' + (window.ChipCAD?.fmtLenUnit ? window.ChipCAD.fmtLenUnit(v) : v)).join(', ');
      toast('Parametric rebuild: ' + txt);
    }
    return true;
  } catch (e) {
    console.error('[parametric]', e);
    toast(String(e && e.message || e), true);
    return false;
  } finally {
    P.busy = false;
    if (P.pending) { const [v, o] = P.pending; P.pending = null; setTimeout(() => setParameters(v, o), 0); }
  }
}

// Rebuild from whatever is currently stored in the project's parameters (after HUD edits / config switch).
async function rebuildFromMeta(opts = {}) {
  const proj = await fetchProject();
  const sm = proj.scene_meta || {};
  const b = bindingsOf(sm);
  if (!b) return false;
  return setParameters({}, { ...opts, toast: opts.toast ?? false });
}

function hasBindings() { return !!bindingsOf(meta()); }

function dimParamName(d) {
  return d && typeof d.paramName === 'string' && d.paramName ? d.paramName : null;
}

// Called from app.js when a placed/live dimension label is edited.
async function driveDimension(d, targetMm) {
  const name = dimParamName(d);
  if (!name) return false;
  if (!Number.isFinite(targetMm) || targetMm < 0.5) { toast('That size is too small.', true); return true; }
  await setParameters({ [name]: targetMm });
  return true;
}

window.ChipCADParametric = { setParameters, rebuildFromMeta, hasBindings, driveDimension, dimParamName, applyBindings, paramValues, beginLiveEdit, previewParameters, commitLiveEdit, liveEditActive };

// Called by v014.js after a parameter edit / add / delete / configuration switch in the Parameters HUD.
function onParametersEdited() {
  setTimeout(() => { if (hasBindings()) rebuildFromMeta({ toast: true }); }, 350);
}
window.ChipCADParametric.onParametersEdited = onParametersEdited;
