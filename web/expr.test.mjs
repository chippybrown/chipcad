import {
  parseLengthMm,
  evalLengthMm,
  evalNumber,
} from './expr.js';

let failed = 0;
let passed = 0;

function almost(a, b, eps = 1e-6) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
}

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log('ok  ' + name);
  } else {
    failed += 1;
    console.error('FAIL  ' + name + (detail ? '  ' + detail : ''));
  }
}

function len(expr, units, expectedMm) {
  const r = evalLengthMm(expr, { units });
  check(
    `${units}: ${expr} → ${expectedMm} mm`,
    r.ok && almost(r.valueMm, expectedMm),
    r.ok ? `got ${r.valueMm}` : r.error,
  );
}

function bad(expr, units = 'mm') {
  const r = evalLengthMm(expr, { units });
  check(`${units}: ${expr} is invalid`, !r.ok, r.ok ? `got ${r.valueMm}` : '');
}

// Shared length parser cases the rectangle/Push-Pull PR also keeps working.
const lengthCases = [
  ['2\'', 'mm', 609.6],
  ['2ft', 'mm', 609.6],
  ['2 feet', 'mm', 609.6],
  ['24', 'mm', 24],
  ['24', 'in', 609.6],
  ['2\'6"', 'mm', 762],
  ['2-6', 'mm', 762],
  ['10mm', 'in', 10],
  ['2.5cm', 'mm', 25],
  ['1m', 'mm', 1000],
  ['3/4"', 'mm', 19.05],
  ['1-1/2"', 'mm', 38.1],
  ['24"', 'mm', 609.6],
  ['24 in', 'mm', 609.6],
  ['-2\'', 'mm', -609.6],
];
for (const [s, units, mm] of lengthCases) {
  const got = parseLengthMm(s, units);
  check(`parseLengthMm(${JSON.stringify(s)}, ${units})`, almost(got, mm), `got ${got}`);
}

// Required expression examples.
len('600 + 18*2', 'mm', 636);
len('600 + 18*2', 'in', 636 * 25.4);
len('24 - 3/4', 'in', (24 - 0.75) * 25.4);
len('24 - 3/4', 'mm', 24 - 0.75);
len('(36-1.5)/2', 'mm', 17.25);
len('(36-1.5)/2', 'in', 17.25 * 25.4);
len('50mm - 0.25in', 'mm', 50 - 0.25 * 25.4);
len('50mm - 0.25in', 'in', 50 - 0.25 * 25.4);
len('2\'6" / 2', 'mm', 381);
len('2\'6" / 2', 'in', 381);
len('2 ft + 3in', 'mm', 2 * 304.8 + 3 * 25.4);
len('2 ft + 3in', 'in', 2 * 304.8 + 3 * 25.4);

// Parameters panel math still works; variables are millimetres.
{
  const r = evalLengthMm('width / 2 - thickness + 1in', {
    units: 'mm',
    vars: { width: 600, thickness: 19.05 },
  });
  check('params: width / 2 - thickness + 1in', r.ok && almost(r.valueMm, 600 / 2 - 19.05 + 25.4), r.ok ? String(r.valueMm) : r.error);
}

{
  const r = evalLengthMm('max(width, depth) / 2', { units: 'mm', vars: { width: 600, depth: 300 } });
  check('params: max(width, depth) / 2', r.ok && almost(r.valueMm, 300), r.ok ? String(r.valueMm) : r.error);
}

// Unitless numeric fields (counts, angles).
{
  const r = evalNumber('18*2');
  check('number: 18*2', r.ok && almost(r.value, 36), r.ok ? String(r.value) : r.error);
}
{
  const r = evalNumber('(36-1.5)/2');
  check('number: (36-1.5)/2', r.ok && almost(r.value, 17.25), r.ok ? String(r.value) : r.error);
}
{
  const r = evalNumber('10mm');
  check('number: 10mm rejected', !r.ok);
}

bad('600 +');
bad('(36-1.5');
bad('2 / 0');
bad('not a number');
bad('');

if (failed) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
