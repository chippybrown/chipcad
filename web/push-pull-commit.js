// Resolve the distance a Push/Pull commit should send.
// A drag can briefly show 10 mm and then snap back to 0 before mouse-up.
// Typed Enter can land in the heads-up field while the hidden distance box is still 0.

export function resolvePushPullCommitMm({
  deltaMm = 0,
  lastNonZeroDeltaMm = null,
  typedMm = NaN,
  hudMm = NaN,
  shownMm = NaN,
} = {}) {
  const candidates = [hudMm, typedMm, deltaMm, shownMm];
  for (const value of candidates) {
    if (Number.isFinite(value) && Math.abs(value) >= 0.01) return value;
  }
  // An explicit 0 in the distance box means the drag was pulled back to the start.
  if (Number.isFinite(shownMm) && Math.abs(shownMm) < 0.01) return 0;
  if (Number.isFinite(lastNonZeroDeltaMm) && Math.abs(lastNonZeroDeltaMm) >= 0.01) return lastNonZeroDeltaMm;
  return 0;
}

export function pushPullCommitReady(distanceMm) {
  return Number.isFinite(distanceMm) && Math.abs(distanceMm) >= 0.01;
}
