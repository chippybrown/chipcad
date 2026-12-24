import { parseLengthMm, parseLengthInProjectUnits, MM_PER_IN, MM_PER_FT } from './len-parse.js';

function assertClose(actual, expected, label) {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > 1e-6) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function assertNaN(actual, label) {
  if (Number.isFinite(actual)) throw new Error(`${label}: expected NaN, got ${actual}`);
}

const cases = [
  ["2'", 'in', 2 * MM_PER_FT],
  ['2ft', 'in', 2 * MM_PER_FT],
  ['2 ft', 'in', 2 * MM_PER_FT],
  ['2 feet', 'in', 2 * MM_PER_FT],
  ['2 foot', 'mm', 2 * MM_PER_FT],
  ['24', 'in', 24 * MM_PER_IN],
  ['24', 'mm', 24],
  ['24"', 'mm', 24 * MM_PER_IN],
  ['24 in', 'mm', 24 * MM_PER_IN],
  ['2\'6"', 'in', 2 * MM_PER_FT + 6 * MM_PER_IN],
  ["2' 6\"", 'in', 2 * MM_PER_FT + 6 * MM_PER_IN],
  ["2' 6", 'mm', 2 * MM_PER_FT + 6 * MM_PER_IN],
  ['2-6', 'in', 2 * MM_PER_FT + 6 * MM_PER_IN],
  ['2-6', 'mm', 2 * MM_PER_FT + 6 * MM_PER_IN],
  ['10mm', 'in', 10],
  ['10 mm', 'in', 10],
  ['2.5cm', 'mm', 25],
  ['2.5 cm', 'in', 25],
  ['1m', 'mm', 1000],
  ['1 m', 'in', 1000],
  ['-2\'', 'in', -2 * MM_PER_FT],
  ['-24', 'in', -24 * MM_PER_IN],
  ['-24"', 'mm', -24 * MM_PER_IN],
  ['-10mm', 'in', -10],
  ['-2-6', 'in', -(2 * MM_PER_FT + 6 * MM_PER_IN)],
  ['3/8"', 'mm', 0.375 * MM_PER_IN],
  ['1-1/2"', 'in', 1.5 * MM_PER_IN],
  ['1/2', 'in', 0.5 * MM_PER_IN],
  // Mixed units: explicit units convert regardless of the project unit.
  ['5mm', 'in', 5],
  ['5 mm', 'in', 5],
  ['5 millimeter', 'in', 5],
  ['5 millimeters', 'in', 5],
  ['5 millimetre', 'in', 5],
  ['2cm', 'in', 20],
  ['2 cm', 'in', 20],
  ['0.1m', 'in', 100],
  ['0.1 m', 'in', 100],
  ['2"', 'mm', 2 * MM_PER_IN],
  ['2 in', 'mm', 2 * MM_PER_IN],
  ['2 inches', 'mm', 2 * MM_PER_IN],
  ["2'", 'mm', 2 * MM_PER_FT],
  ['2 ft', 'mm', 2 * MM_PER_FT],
  ['2 feet', 'mm', 2 * MM_PER_FT],
];

let failed = 0;
for (const [input, units, expected] of cases) {
  try {
    assertClose(parseLengthMm(input, units), expected, `${JSON.stringify(input)} [${units}]`);
  } catch (err) {
    failed++;
    console.error(err.message);
  }
}

try { assertNaN(parseLengthMm('', 'in'), 'empty'); } catch (err) { failed++; console.error(err.message); }
try { assertNaN(parseLengthMm('nope', 'mm'), 'garbage'); } catch (err) { failed++; console.error(err.message); }

// 5mm typed into an inch project displays as 0.19685"
try {
  assertClose(parseLengthInProjectUnits('5mm', 'in'), 5 / MM_PER_IN, '5mm in inch project');
  assertClose(parseLengthInProjectUnits('5mm', 'in'), 0.1968503937007874, '5mm = 0.19685 in');
  assertClose(parseLengthInProjectUnits('2in', 'mm'), 50.8, '2in in metric project');
  assertClose(parseLengthInProjectUnits('24', 'in'), 24, 'bare 24 stays 24 inches');
  assertClose(parseLengthInProjectUnits('24', 'mm'), 24, 'bare 24 stays 24 mm');
} catch (err) {
  failed++;
  console.error(err.message);
}

if (failed) {
  console.error(failed + ' length parser tests failed');
  process.exit(1);
}
console.log('length parser tests passed:', cases.length + 2);
