import { resolvePushPullCommitMm, pushPullCommitReady } from './push-pull-commit.js';

let passed = 0;
function ok(name, cond) {
  if (!cond) {
    console.error('FAIL', name);
    process.exitCode = 1;
    return;
  }
  passed++;
  console.log('ok', name);
}

ok('typed 10 wins over a drag that snapped back to 0', resolvePushPullCommitMm({ deltaMm: 0, typedMm: 10 }) === 10);
ok('hud 10 wins when the hidden box is still 0', resolvePushPullCommitMm({ deltaMm: 0, typedMm: 0, hudMm: 10 }) === 10);
ok('last nonzero drag distance is kept when the box was cleared', resolvePushPullCommitMm({ deltaMm: 0, lastNonZeroDeltaMm: -10 }) === -10);
ok('dragging back to a displayed 0 cancels', resolvePushPullCommitMm({ deltaMm: 0, shownMm: 0, lastNonZeroDeltaMm: 10 }) === 0);
ok('a displayed 10 commits even if the drag delta snapped to 0', resolvePushPullCommitMm({ deltaMm: 0, shownMm: 10, lastNonZeroDeltaMm: 10 }) === 10);
ok('a typed hud distance wins over a hidden box reset to 0', resolvePushPullCommitMm({ deltaMm: 0, typedMm: 0, hudMm: 10, shownMm: 0 }) === 10);
ok('live drag delta is used when nothing was typed', resolvePushPullCommitMm({ deltaMm: 10 }) === 10);
ok('zero stays zero', resolvePushPullCommitMm({ deltaMm: 0, typedMm: 0, hudMm: 0 }) === 0);
ok('ready only for a real distance', pushPullCommitReady(10) && !pushPullCommitReady(0));
console.log(passed + ' passed');
