// Shared ChipCAD length parser. Returns millimetres, or NaN if the text is not a length.
// Bare numbers use the current document unit (inches when units === 'in', otherwise mm).

export const MM_PER_IN = 25.4;
export const MM_PER_FT = 304.8;

function normalizeQuotes(s) {
  return String(s || '')
    .replace(/[\u2032\u2018\u2019\u02B9]/g, "'")
    .replace(/[\u2033\u201C\u201D\u02BA]/g, '"');
}

function parseNumberToken(raw) {
  const t = String(raw || '').trim();
  if (!t) return NaN;
  const frac = t.match(/^(-?\d+(?:\.\d+)?)?[\s-]*(\d+)\s*\/\s*(\d+)$/);
  if (frac && (frac[1] !== undefined || t.includes('/'))) {
    const whole = frac[1] !== undefined ? parseFloat(frac[1]) : 0;
    const den = parseInt(frac[3], 10);
    if (!den) return NaN;
    const part = parseInt(frac[2], 10) / den;
    const signed = whole < 0 || /^-/.test(t) ? whole - part : whole + part;
    return signed;
  }
  if (/^[+-]?\d*\.?\d+$/.test(t)) {
    const n = parseFloat(t);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

function applySign(mm, negative) {
  if (!Number.isFinite(mm)) return NaN;
  return negative ? -Math.abs(mm) : mm;
}

/**
 * Parse a length string into millimetres.
 * Accepts 2', 2ft, 2 feet, 24, 24", 2'6", 2' 6", 2-6, mm/cm/m, fractions, and negatives.
 * @param {string} str
 * @param {'mm'|'in'} units current document units for bare numbers
 */
export function parseLengthMm(str, units = 'mm') {
  let s = normalizeQuotes(str).trim();
  if (!s) return NaN;

  let negative = false;
  if (/^[-−]/.test(s)) {
    negative = true;
    s = s.replace(/^[-−]\s*/, '');
  } else if (/^\+/.test(s)) {
    s = s.replace(/^\+\s*/, '');
  }
  if (!s) return NaN;

  const lower = s.toLowerCase();

  // Compound feet + inches: 2'6", 2' 6", 2'-6", 2ft 6in, 2 feet 6 inches, 2'6
  const ftIn = s.match(
    /^(\d+(?:\.\d+)?)\s*(?:'|ft|foot|feet)\s*-?\s*(\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)\s*(?:"|in|inch|inches)?$/i
  );
  if (ftIn) {
    const feet = parseFloat(ftIn[1]);
    const inches = parseNumberToken(ftIn[2]);
    if (Number.isFinite(feet) && Number.isFinite(inches)) {
      return applySign(feet * MM_PER_FT + inches * MM_PER_IN, negative);
    }
  }

  // Feet-inches shorthand used on drawings: 2-6  (= 2 ft 6 in). Not a fraction (no slash).
  const dashFtIn = s.match(/^(\d+)\s*-\s*(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)?$/i);
  if (dashFtIn && !s.includes('/')) {
    const feet = parseInt(dashFtIn[1], 10);
    const inches = parseFloat(dashFtIn[2]);
    if (Number.isFinite(feet) && Number.isFinite(inches)) {
      return applySign(feet * MM_PER_FT + inches * MM_PER_IN, negative);
    }
  }

  // Feet only: 2', 2 ft, 2ft, 2 feet, 2 foot
  const feetOnly = s.match(/^(\d+(?:\.\d+)?|\d+\s*\/\s*\d+)\s*(?:'|ft|foot|feet)$/i);
  if (feetOnly) {
    const feet = parseNumberToken(feetOnly[1]);
    if (Number.isFinite(feet)) return applySign(feet * MM_PER_FT, negative);
  }

  // Inches: 24", 24 in, 5 inches, 3/8", 1-1/2". Explicit units always win over project units.
  const inchOnly = s.match(/^(.+?)\s*(?:"|in|inch|inches)$/i);
  if (inchOnly) {
    const inches = parseNumberToken(inchOnly[1].replace(/["in]+$/i, '').trim() || inchOnly[1]);
    const n = Number.isFinite(inches) ? inches : parseNumberToken(inchOnly[1]);
    if (Number.isFinite(n)) return applySign(n * MM_PER_IN, negative);
  }

  // Metric: 10mm, 5 mm, 5 millimeter(s), 2.5 cm, 1 m. Explicit units always win over project units.
  const metric = lower.match(/^(.+?)\s*(mm|millimetres?|millimeters?|cm|centimetres?|centimeters?|m|metres?|meters?)$/);
  if (metric) {
    const n = parseNumberToken(metric[1]);
    if (!Number.isFinite(n)) return NaN;
    const u = metric[2];
    let mm = n;
    if (u === 'cm' || u.startsWith('centi')) mm = n * 10;
    else if (u === 'm' || u.startsWith('metre') || u.startsWith('meter')) mm = n * 1000;
    return applySign(mm, negative);
  }

  // Bare fraction or number in current document units
  const bare = parseNumberToken(s);
  if (Number.isFinite(bare)) {
    const mm = units === 'in' ? bare * MM_PER_IN : bare;
    return applySign(mm, negative);
  }

  return NaN;
}

/** Parse a length and return it in the project's display unit (inches or mm). */
export function parseLengthInProjectUnits(str, units = 'mm') {
  const mm = parseLengthMm(str, units);
  if (!Number.isFinite(mm)) return NaN;
  return units === 'in' ? mm / MM_PER_IN : mm;
}
