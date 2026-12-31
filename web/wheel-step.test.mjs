import { pickNiceStepMm, snapToStep, ladderForUnits } from './wheel-step.js';

let failed = 0;
function check(cond, label) {
  if (!cond) { failed++; console.error(label); }
}

// Zoomed in: 20 px per mm → 10 px wants 0.5 mm, which is on the metric ladder.
const fine = pickNiceStepMm(20, 'mm');
check(fine.mm === 0.5, 'zoomed-in metric step should be 0.5mm, got ' + fine.mm);
check(fine.px >= 5 && fine.px <= 15, 'zoomed-in metric step should land in 5-15px, got ' + fine.px);

// Zoomed out: 0.05 px per mm → 10 px wants 200 mm.
const coarse = pickNiceStepMm(0.05, 'mm');
check(coarse.mm === 200, 'zoomed-out metric step should be 200mm, got ' + coarse.mm);
check(coarse.px >= 5 && coarse.px <= 15, 'zoomed-out metric step should land in 5-15px, got ' + coarse.px);

// Imperial: 8 px per inch = 8/25.4 px per mm. 10 px wants ~1.25", nearest nice is 1".
const inchPpm = 8 / 25.4;
const inch = pickNiceStepMm(inchPpm, 'in');
check(Math.abs(inch.mm - 25.4) < 1e-6, 'imperial step near 1 inch, got ' + inch.mm);

const finer = pickNiceStepMm(inchPpm, 'in', { shift: true });
check(finer.mm < inch.mm, 'Shift should pick a finer imperial step');

check(Math.abs(snapToStep(13.2, 5) - 15) < 1e-9, 'snap 13.2 to 5mm grid');
check(ladderForUnits('in').some(s => s.label === "1'"), 'imperial ladder includes 1 foot');
check(ladderForUnits('in').some(s => s.label === '1/16"'), 'imperial ladder includes 1/16 inch');

if (failed) {
  console.error(failed + ' wheel-step tests failed');
  process.exit(1);
}
console.log('wheel-step tests passed');
