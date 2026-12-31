// Zoom-aware "nice" mouse-wheel steps. Target ~10 screen pixels per click (5–15 px band).

export const IN_LADDER = [
  [1 / 32, '1/32"'], [1 / 16, '1/16"'], [1 / 8, '1/8"'], [1 / 4, '1/4"'], [1 / 2, '1/2"'],
  [1, '1"'], [2, '2"'], [3, '3"'], [6, '6"'], [12, "1'"], [24, "2'"], [36, "3'"], [48, "4'"], [60, "5'"], [120, "10'"],
];

export const MM_LADDER = [
  [0.1, '0.1mm'], [0.25, '0.25mm'], [0.5, '0.5mm'], [1, '1mm'], [2, '2mm'], [5, '5mm'], [10, '10mm'],
  [20, '20mm'], [25, '25mm'], [50, '50mm'], [100, '100mm'], [200, '200mm'], [250, '250mm'],
  [500, '500mm'], [1000, '1m'], [2000, '2m'], [5000, '5m'],
];

const MM_PER_IN = 25.4;

export function ladderForUnits(units) {
  const src = units === 'in' ? IN_LADDER : MM_LADDER;
  const k = units === 'in' ? MM_PER_IN : 1;
  return src.map(([v, label]) => ({ mm: v * k, label }));
}

export function snapToStep(valueMm, stepMm) {
  if (!(stepMm > 0) || !Number.isFinite(valueMm)) return valueMm;
  return Math.round(valueMm / stepMm) * stepMm;
}

/**
 * Pick a nice step so one wheel click is about 5–15 screen pixels.
 * @param {number} pixelsPerMm
 * @param {'mm'|'in'} units
 * @param {{ shift?: boolean, maxMm?: number }} opts
 */
export function pickNiceStepMm(pixelsPerMm, units = 'mm', opts = {}) {
  const ladder = ladderForUnits(units);
  const ppm = Number(pixelsPerMm);
  const targetPx = 10;
  const targetMm = ppm > 1e-9 ? targetPx / ppm : (units === 'in' ? MM_PER_IN : 1);

  let best = 0;
  let bestScore = Infinity;
  for (let i = 0; i < ladder.length; i++) {
    const px = ppm > 1e-9 ? ladder[i].mm * ppm : 10;
    let score = Math.abs(px - targetPx);
    if (px < 5) score += (5 - px) * 2;
    if (px > 15) score += (px - 15) * 2;
    // Tie-break toward the target millimetre size.
    score += Math.abs(Math.log((ladder[i].mm || 1e-9) / targetMm)) * 0.01;
    if (score < bestScore - 1e-12) {
      bestScore = score;
      best = i;
    }
  }

  if (opts.shift) best = Math.max(0, best - 1);
  if (Number.isFinite(opts.maxMm) && opts.maxMm > 0) {
    while (best > 0 && ladder[best].mm > opts.maxMm * (1 + 1e-6)) best--;
  }
  const chosen = ladder[best];
  return {
    mm: chosen.mm,
    label: chosen.label,
    index: best,
    px: ppm > 1e-9 ? chosen.mm * ppm : null,
  };
}
