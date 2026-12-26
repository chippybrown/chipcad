// Resolve the distance a Push/Pull commit should send.
// A commit click can land back on the face and recompute the hover distance to 0.
// Typed Enter lands in the heads-up field while the hidden distance box may read 0.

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
