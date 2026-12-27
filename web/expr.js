// Shared ChipCAD expression + length evaluator.
import { parseLengthMm as parseSharedLengthMm } from './len-parse.js';
// Every numeric input (tool pills, Push/Pull, dimensions, properties, parameters,
// dialogs) goes through evalLengthMm / evalNumber so math and mixed units
// behave the same everywhere.
//
// Length literals kept compatible with the shared parser:
//   2'  2ft  2 feet  24  2'6"  2-6  mm/cm/m  inches  fractions
// Bare numbers use the project units. Mixed units convert to millimetres.

const MM_PER_IN = 25.4;
const MM_PER_FT = 304.8;

const UNIT_MM = {
  mm: 1, millimeter: 1, millimeters: 1, millimetre: 1, millimetres: 1,
  cm: 10, centimeter: 10, centimeters: 10, centimetre: 10, centimetres: 10,
  m: 1000, meter: 1000, meters: 1000, metre: 1000, metres: 1000,
  in: MM_PER_IN, inch: MM_PER_IN, inches: MM_PER_IN,
  ft: MM_PER_FT, foot: MM_PER_FT, feet: MM_PER_FT,
};

function projectMmPerUnit(units) {
  return units === 'in' ? MM_PER_IN : 1;
}

function normalizeInput(str) {
  return String(str ?? '')
    .replace(/[\u2032\u2019\u02B9]/g, "'")
    .replace(/[\u2033\u201D\u02BA]/g, '"')
    .replace(/\u2212/g, '-')
    .trim();
}

function skipWs(s, i) {
  while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i += 1;
  return i;
}

function readRawNumber(s, i) {
  const start = i;
  if (s[i] === '.') {
    i += 1;
    if (i >= s.length || s[i] < '0' || s[i] > '9') return null;
    while (i < s.length && s[i] >= '0' && s[i] <= '9') i += 1;
  } else if (s[i] >= '0' && s[i] <= '9') {
    while (i < s.length && s[i] >= '0' && s[i] <= '9') i += 1;
    if (s[i] === '.') {
      i += 1;
      while (i < s.length && s[i] >= '0' && s[i] <= '9') i += 1;
    }
  } else {
    return null;
  }
  const n = Number(s.slice(start, i));
  return Number.isFinite(n) ? { n, i } : null;
}

function readUnit(s, i) {
  if (i >= s.length) return null;
  if (s[i] === '"') return { unit: 'in', i: i + 1, feet: false };
  if (s[i] === "'") return { unit: 'ft', i: i + 1, feet: true };
  if (!/[A-Za-z]/.test(s[i])) return null;
  const start = i;
  while (i < s.length && /[A-Za-z]/.test(s[i])) i += 1;
  const word = s.slice(start, i).toLowerCase();
  if (UNIT_MM[word] == null) return null;
  return { unit: word, i, feet: word === 'ft' || word === 'foot' || word === 'feet' };
}

function readSimpleFraction(s, i) {
  // N/D with optional spaces
  const a = readRawNumber(s, i);
  if (!a || !Number.isInteger(a.n)) return null;
  let j = skipWs(s, a.i);
  if (s[j] !== '/') return null;
  j = skipWs(s, j + 1);
  const b = readRawNumber(s, j);
  if (!b || !Number.isInteger(b.n) || b.n === 0) return null;
  return { n: a.n / b.n, i: b.i };
}

function unitFollows(s, i) {
  const j = skipWs(s, i);
  return !!readUnit(s, j);
}

function atEndish(s, i) {
  return skipWs(s, i) >= s.length;
}

// Read one unsigned length/number literal. In expression mode, bare N/D is left
// for the math parser (division), except mixed fractions like 1-1/2.
function readLiteral(s, i, units, standalone) {
  i = skipWs(s, i);
  const first = readRawNumber(s, i);
  if (!first) return null;
  let value = first.n;
  let j = first.i;
  let consumedFraction = false;

  // Mixed fraction with dash: 1-1/2 (no spaces — "24 - 3/4" is subtraction)
  if (s[j] === '-') {
    const frac = readSimpleFraction(s, j + 1);
    if (frac) {
      value = first.n + frac.n;
      j = frac.i;
      consumedFraction = true;
    }
  }

  // Mixed fraction with space: 1 1/2  (only if a unit or end follows)
  if (!consumedFraction) {
    const k = skipWs(s, j);
    if (k > j) {
      const frac = readSimpleFraction(s, k);
      if (frac && (standalone || unitFollows(s, frac.i) || atEndish(s, frac.i))) {
        value = first.n + frac.n;
        j = frac.i;
        consumedFraction = true;
      }
    }
  }

  // Simple fraction 3/4: standalone, or immediately followed by a unit.
  if (!consumedFraction) {
    const k = skipWs(s, j);
    if (s[k] === '/') {
      const frac = readSimpleFraction(s, i);
      if (frac && (standalone || unitFollows(s, frac.i))) {
        value = frac.n;
        j = frac.i;
        consumedFraction = true;
      }
    }
  }

  j = skipWs(s, j);
  const u = readUnit(s, j);
  let hadUnit = false;
  let mm;

  if (u) {
    hadUnit = true;
    j = u.i;
    if (u.feet) {
      mm = value * MM_PER_FT;
      const k = skipWs(s, j);
      // 2'6" / 2' 6" / 2 ft 6 in / 2ft6in / 2' 6
      const inch = readRawNumber(s, k);
      if (inch) {
        let inchVal = inch.n;
        let p = inch.i;
        const dashFrac = (() => {
          const t = skipWs(s, p);
          if (s[t] !== '-') return null;
          return readSimpleFraction(s, skipWs(s, t + 1));
        })();
        if (dashFrac) {
          inchVal = inch.n + dashFrac.n;
          p = dashFrac.i;
        } else {
          const frac = readSimpleFraction(s, p);
          if (frac && (unitFollows(s, frac.i) || atEndish(s, frac.i) || s[skipWs(s, frac.i)] === '"' || s[skipWs(s, frac.i)] === "'")) {
            inchVal = frac.n;
            p = frac.i;
          }
        }
        p = skipWs(s, p);
        const iu = readUnit(s, p);
        if (!iu || !iu.feet) {
          mm += inchVal * MM_PER_IN;
          j = iu && !iu.feet ? iu.i : p;
        }
      }
    } else {
      mm = value * UNIT_MM[u.unit];
    }
  } else {
    mm = value * projectMmPerUnit(units);
  }

  return { mm, i: j, hadUnit, raw: value };
}

function parseDashFeetInches(s) {
  const m = s.match(/^([+-]?)(\d+)\s*-\s*(\d+)$/);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * MM_PER_FT + Number(m[3]) * MM_PER_IN);
}

export function parseLengthMm(str, units = 'mm') {
  const shared = parseSharedLengthMm(str, units);
  if (Number.isFinite(shared)) return shared;
  const s = normalizeInput(str);
  if (!s) return NaN;
  const dash = parseDashFeetInches(s);
  if (dash != null) return dash;
  let i = 0;
  let sign = 1;
  if (s[0] === '+' || s[0] === '-') {
    if (s[0] === '-') sign = -1;
    i = skipWs(s, 1);
  }
  const lit = readLiteral(s, i, units, true);
  if (!lit) return NaN;
  if (skipWs(s, lit.i) !== s.length) return NaN;
  return sign * lit.mm;
}

function tokenizeExpr(s, units) {
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    i = skipWs(s, i);
    if (i >= s.length) break;
    const c = s[i];
    if ('+-*/^(),'.includes(c)) {
      tokens.push({ t: c });
      i += 1;
      continue;
    }
    if ((c >= '0' && c <= '9') || (c === '.' && s[i + 1] >= '0' && s[i + 1] <= '9')) {
      const lit = readLiteral(s, i, units, false);
      if (!lit) throw new Error('Invalid number');
      tokens.push({ t: 'num', v: lit.mm, bare: !lit.hadUnit, raw: lit.raw });
      i = lit.i;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const start = i;
      i += 1;
      while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) i += 1;
      const name = s.slice(start, i);
      if (name.toLowerCase() === 'pi') tokens.push({ t: 'num', v: Math.PI, bare: true, raw: Math.PI });
      else tokens.push({ t: 'ident', name });
      continue;
    }
    throw new Error(`Unexpected character '${c}'`);
  }
  return tokens;
}

function evalFn(name, args) {
  const n = name.toLowerCase();
  if (n === 'abs' && args.length === 1) return Math.abs(args[0]);
  if (n === 'sqrt' && args.length === 1) {
    if (args[0] < 0) throw new Error('sqrt of negative number');
    return Math.sqrt(args[0]);
  }
  if (n === 'sin' && args.length === 1) return Math.sin(args[0] * Math.PI / 180);
  if (n === 'cos' && args.length === 1) return Math.cos(args[0] * Math.PI / 180);
  if (n === 'tan' && args.length === 1) return Math.tan(args[0] * Math.PI / 180);
  if (n === 'round' && args.length === 1) return Math.round(args[0]);
  if (n === 'floor' && args.length === 1) return Math.floor(args[0]);
  if (n === 'ceil' && args.length === 1) return Math.ceil(args[0]);
  if (n === 'min' && args.length === 2) return Math.min(args[0], args[1]);
  if (n === 'max' && args.length === 2) return Math.max(args[0], args[1]);
  throw new Error(`Unsupported function or arity: ${name}(${args.length})`);
}

function lookupVar(name, vars) {
  if (!vars) return undefined;
  if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(vars)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function parseExpression(tokens, vars) {
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  // Quantities are millimetres. Bare numbers are lengths in project units, and
  // become scalars when they are the right-hand side of * or /.
  const qty = (mm, bare = false, raw = mm) => ({ mm, bare, raw });
  const asScalar = (q) => (q.bare ? q.raw : q.mm);

  function parseExpr() {
    let lhs = parseTerm();
    while (peek() && (peek().t === '+' || peek().t === '-')) {
      const op = next().t;
      const rhs = parseTerm();
      lhs = qty(op === '+' ? lhs.mm + rhs.mm : lhs.mm - rhs.mm, false, 0);
    }
    return lhs;
  }
  function parseTerm() {
    let lhs = parsePow();
    while (peek() && (peek().t === '*' || peek().t === '/')) {
      const op = next().t;
      const rhs = parsePow();
      if (op === '/') {
        const denom = rhs.bare ? rhs.raw : (lhs.bare && !rhs.bare ? rhs.mm : asScalar(rhs));
        if (Math.abs(denom) < 1e-15) throw new Error('Division by zero');
        if (lhs.bare && !rhs.bare) lhs = qty(lhs.raw / rhs.mm, false, 0);
        else lhs = qty(lhs.mm / denom, lhs.bare && rhs.bare, lhs.bare && rhs.bare ? lhs.raw / rhs.raw : 0);
      } else if (lhs.bare && !rhs.bare) {
        lhs = qty(lhs.raw * rhs.mm, false, 0);
      } else {
        const scale = rhs.bare ? rhs.raw : asScalar(rhs);
        lhs = qty(lhs.mm * scale, lhs.bare && rhs.bare, lhs.bare && rhs.bare ? lhs.raw * rhs.raw : 0);
      }
    }
    return lhs;
  }
  function parsePow() {
    const base = parseUnary();
    if (peek() && peek().t === '^') {
      next();
      const exp = parsePow();
      const e = asScalar(exp);
      return qty(base.mm ** e, base.bare, base.bare ? base.raw ** e : 0);
    }
    return base;
  }
  function parseUnary() {
    if (peek() && peek().t === '+') { next(); return parseUnary(); }
    if (peek() && peek().t === '-') {
      next();
      const q = parseUnary();
      return qty(-q.mm, q.bare, -q.raw);
    }
    return parsePrimary();
  }
  function parsePrimary() {
    const tok = next();
    if (!tok) throw new Error('Expected number, parameter, or "("');
    if (tok.t === 'num') return qty(tok.v, !!tok.bare, tok.raw ?? tok.v);
    if (tok.t === '(') {
      const v = parseExpr();
      if (!peek() || peek().t !== ')') throw new Error("Missing closing ')'");
      next();
      return v;
    }
    if (tok.t === 'ident') {
      if (peek() && peek().t === '(') {
        next();
        const args = [];
        if (!(peek() && peek().t === ')')) {
          args.push(parseExpr().mm);
          while (peek() && peek().t === ',') {
            next();
            args.push(parseExpr().mm);
          }
        }
        if (!peek() || peek().t !== ')') throw new Error(`Missing ')' in call to ${tok.name}`);
        next();
        return qty(evalFn(tok.name, args), false, 0);
      }
      const v = lookupVar(tok.name, vars);
      if (v == null || !Number.isFinite(Number(v))) throw new Error(`Unknown parameter '${tok.name}'`);
      return qty(Number(v), false, 0);
    }
    throw new Error('Expected number, parameter, or "("');
  }

  const value = parseExpr();
  if (pos < tokens.length) throw new Error('Unexpected extra input');
  if (!Number.isFinite(value.mm)) throw new Error('Expression is not a finite number');
  return value.mm;
}

function currentUnits(opts) {
  if (opts && opts.units) return opts.units;
  try {
    if (typeof window !== 'undefined' && window.ChipCAD?.getUnits) return window.ChipCAD.getUnits() || 'mm';
  } catch (_) {}
  return 'mm';
}

function currentVars(opts) {
  if (opts && opts.vars) return opts.vars;
  try {
    if (typeof window !== 'undefined' && window.ChipCAD?.getParamVars) return window.ChipCAD.getParamVars() || {};
  } catch (_) {}
  return {};
}

export function evalLengthMm(str, opts = {}) {
  const units = currentUnits(opts);
  const vars = currentVars(opts);
  const s = normalizeInput(str);
  if (!s) return { ok: false, error: 'Enter a value', valueMm: NaN };

  // The shared length parser treats "24 - 3/4" as a mixed fraction. Spaced
  // operators and parentheses are expressions, so only use that parser when
  // the text is a single length literal.
  const looksLikeExpr = /[()+*]/.test(s) || /\s[+\-*/]\s/.test(s) || /\s\/\s/.test(s);
  if (!looksLikeExpr) {
    const standalone = parseLengthMm(s, units);
    if (Number.isFinite(standalone)) return { ok: true, valueMm: standalone, error: null };
  }

  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) {
    const v = lookupVar(s, vars);
    if (v != null && Number.isFinite(Number(v))) return { ok: true, valueMm: Number(v), error: null };
  }

  try {
    const tokens = tokenizeExpr(s, units);
    const valueMm = parseExpression(tokens, vars);
    return { ok: true, valueMm, error: null };
  } catch (err) {
    return { ok: false, valueMm: NaN, error: err && err.message ? err.message : 'Invalid expression' };
  }
}

export function evalNumber(str, opts = {}) {
  const s = normalizeInput(str);
  if (!s) return { ok: false, error: 'Enter a value', value: NaN };
  if (/[0-9]\s*(mm|cm|m|in|inch|inches|ft|foot|feet)\b/i.test(s) || /["']/.test(s)) {
    return { ok: false, error: 'Units are not used here', value: NaN };
  }
  const r = evalLengthMm(s, { ...opts, units: 'mm' });
  if (!r.ok) return { ok: false, error: r.error, value: NaN };
  return { ok: true, value: r.valueMm, error: null };
}

export function evalLengthMmOrNaN(str, opts = {}) {
  const r = evalLengthMm(str, opts);
  return r.ok ? r.valueMm : NaN;
}

export function evalNumberOrNaN(str, opts = {}) {
  const r = evalNumber(str, opts);
  return r.ok ? r.value : NaN;
}

const HINT_CLASS = 'expr-hint';
const INVALID_CLASS = 'expr-invalid';

const SKIP_INPUT_TYPES = new Set([
  'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color',
  'hidden', 'date', 'time', 'datetime-local', 'month', 'week',
  'password', 'email', 'url', 'search', 'range',
]);

const TEXT_FIELD_IDS = new Set([
  'insp-name', 'v-par-name', 'v-tx-str', 'dr-title', 'dr-author', 'dr-scale',
  'paint-custom-hex',
]);

function inputType(el) {
  return (el.getAttribute('type') || 'text').toLowerCase();
}

function looksNumericValue(v) {
  const s = String(v || '').trim();
  if (!s) return false;
  return /^[+-]?[\d./'"\s-]+(mm|cm|m|in|ft|inch|inches|feet|foot|deg|°)?$/i.test(s)
    || /[+\-*/^()]/.test(s);
}

export function exprKindForInput(el) {
  if (!el || el.tagName !== 'INPUT' || el.disabled || el.readOnly) return null;
  if (el.dataset?.expr === 'off' || el.dataset?.noExpr === '1') return null;
  const type = inputType(el);
  if (SKIP_INPUT_TYPES.has(type)) return null;
  if (TEXT_FIELD_IDS.has(el.id)) return null;
  if (el.classList?.contains('part-rename-input') || el.classList?.contains('name-input')) return null;
  if (el.dataset?.expr === 'len' || el.dataset?.expr === 'num') return el.dataset.expr;

  const ctx = [
    el.id || '', el.name || '', el.className || '',
    el.dataset?.dim || '', el.dataset?.field || '', el.dataset?.key || '',
    el.dataset?.len || '', el.dataset?.num || '', el.dataset?.kind || '',
    el.getAttribute('aria-label') || '',
  ].join(' ').toLowerCase();
  const row = el.closest?.('.hud-row, .dim-field, .prop-row, label, .v14-row, .shp-row, .cj-row, .pp-field');
  const label = ((row && row.textContent) || '').toLowerCase();
  const blob = ctx + ' ' + label;

  if (el.classList.contains('hp-txt')) return null;

  const isCount = (el.getAttribute('step') === '1' || /\b(count|sides|segs|segments|teeth|tabs|copies|qty)\b/.test(blob))
    && !/\b(width|depth|height|dist|length|radius)\b/.test(blob);
  const isAngle = /\b(angle|draft|rot|rotation|deg|tilt|bevel|sweep)\b/.test(blob) || /°/.test(blob);
  const isLen = !!(
    el.classList.contains('dim-input')
    || el.classList.contains('placed-dim-input')
    || el.classList.contains('hist-edit-inp')
    || el.dataset?.dim
    || el.dataset?.len
    || el.dataset?.kind === 'len'
    || el.id === 'pp-dist'
    || el.id === 'fc-val'
    || el.id === 'cc66-live-val'
    || el.id === 'v-par-expr'
    || el.classList.contains('v-par-edit')
    || /\b(dist|distance|width|depth|height|length|radius|dia|diameter|thick|offset|travel|spacing|clearance)\b/.test(blob)
  );

  if (isCount || isAngle) return 'num';
  if (isLen) return 'len';
  if (type === 'number') return 'num';
  if (el.classList.contains('hud-input') || el.classList.contains('v-in') || el.classList.contains('shp-in') || el.classList.contains('cj-in')) {
    if (looksNumericValue(el.value) || el.getAttribute('inputmode') === 'decimal') return 'len';
  }
  return null;
}

function hintAnchor(el) {
  const row = el.closest?.('.hud-row, .v-list-row, .dim-field, .v14-row, .shp-row, .cj-row, .pp-field');
  return row || el.parentElement || el;
}

function hintKey(el) {
  if (el.id) return el.id;
  if (!el.dataset.exprHintId) el.dataset.exprHintId = 'e' + Math.random().toString(36).slice(2, 8);
  return el.dataset.exprHintId;
}

export function clearExprHint(el) {
  if (!el) return;
  el.classList.remove(INVALID_CLASS);
  el.removeAttribute('aria-invalid');
  if (el.dataset.exprTitleSaved !== undefined) {
    if (el.dataset.exprTitleSaved) el.title = el.dataset.exprTitleSaved;
    else el.removeAttribute('title');
    delete el.dataset.exprTitleSaved;
  }
  const key = hintKey(el);
  const root = el.closest?.('.float-hud, .dims-pop, .hud-row, .dim-field, .inspector, body') || document;
  root.querySelectorAll?.(`.${HINT_CLASS}[data-for="${key}"]`).forEach((n) => n.remove());
}

export function showExprHint(el, message) {
  if (!el) return;
  el.classList.add(INVALID_CLASS);
  el.setAttribute('aria-invalid', 'true');
  if (el.dataset.exprTitleSaved === undefined) el.dataset.exprTitleSaved = el.getAttribute('title') || '';
  const key = hintKey(el);
  const host = hintAnchor(el);
  let hint = host.querySelector?.(`.${HINT_CLASS}[data-for="${key}"]`);
  if (!hint) {
    hint = document.createElement('div');
    hint.className = HINT_CLASS;
    hint.dataset.for = key;
    if (el.parentElement) el.parentElement.insertBefore(hint, el.nextSibling);
    else host.appendChild(hint);
  }
  hint.textContent = message || 'Invalid expression';
  el.title = hint.textContent;
  try { hint.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (_) {}
}

export function validateExprInput(el, opts = {}) {
  const kind = exprKindForInput(el);
  if (!kind) return { ok: true, kind: null };
  const raw = String(el.value ?? '').trim();
  if (!raw) return { ok: false, kind, error: 'Enter a value' };
  const assign = kind === 'len' ? /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(raw) : null;
  if (assign) {
    const r = evalLengthMm(assign[2], opts);
    return r.ok ? { ok: true, kind, valueMm: r.valueMm } : { ok: false, kind, error: r.error };
  }
  if (kind === 'len' && raw.includes(',')) {
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      for (const p of parts) {
        const r = evalLengthMm(p, opts);
        if (!r.ok) return { ok: false, kind, error: r.error };
      }
      return { ok: true, kind };
    }
  }
  if (kind === 'num') {
    const r = evalNumber(raw, opts);
    return r.ok ? { ok: true, kind, value: r.value } : { ok: false, kind, error: r.error };
  }
  const r = evalLengthMm(raw, opts);
  return r.ok ? { ok: true, kind, valueMm: r.valueMm } : { ok: false, kind, error: r.error };
}

function prepareInput(el) {
  const kind = exprKindForInput(el);
  if (!kind) return;
  if (inputType(el) === 'number') {
    el.setAttribute('type', 'text');
    el.setAttribute('inputmode', 'decimal');
  }
  el.dataset.expr = kind;
  el.setAttribute('autocomplete', 'off');
  el.spellcheck = false;
}

function refreshHint(el, opts) {
  if (!exprKindForInput(el)) return;
  const raw = String(el.value ?? '').trim();
  if (!raw) { clearExprHint(el); return; }
  const r = validateExprInput(el, opts);
  if (r.ok) clearExprHint(el);
  else showExprHint(el, r.error);
}

let installed = false;

export function installExprInputs(opts = {}) {
  if (typeof document === 'undefined') return;
  const getOpts = () => ({
    units: opts.getUnits ? opts.getUnits() : currentUnits(opts),
    vars: opts.getVars ? opts.getVars() : currentVars(opts),
  });

  const scan = (root = document) => {
    root.querySelectorAll?.('input').forEach(prepareInput);
  };
  scan();

  if (installed) return;
  installed = true;

  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        if (n.tagName === 'INPUT') prepareInput(n);
        else scan(n);
      });
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });

  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!exprKindForInput(el)) return;
    prepareInput(el);
    el.dataset.exprOrig = el.value;
  }, true);

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!exprKindForInput(el)) return;
    refreshHint(el, getOpts());
  }, true);

  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!el || el.tagName !== 'INPUT') return;
    if (!exprKindForInput(el)) return;
    if (e.key === 'Escape') {
      if (el.dataset.exprOrig != null) el.value = el.dataset.exprOrig;
      clearExprHint(el);
      return;
    }
    if (e.key === 'Enter') {
      const r = validateExprInput(el, getOpts());
      if (!r.ok) {
        e.preventDefault();
        e.stopPropagation();
        showExprHint(el, r.error);
      }
    }
  }, true);
}

if (typeof window !== 'undefined') {
  window.ChipCADExpr = {
    parseLengthMm,
    evalLengthMm,
    evalNumber,
    evalLengthMmOrNaN,
    evalNumberOrNaN,
    validateExprInput,
    exprKindForInput,
    showExprHint,
    clearExprHint,
    installExprInputs,
  };
}
