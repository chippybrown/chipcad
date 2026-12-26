/**
 * 0.1.51: exact typed corners on a one-side-at-a-time line box,
 * and no loose sketch left after the shell becomes a solid.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : ''));
}

async function worldToScreen(page, x, y, z = 0) {
  return page.evaluate(([x, y, z]) => {
    const C = window.ChipCAD;
    const v = new C.THREE.Vector3(x, y, z).project(C.camera);
    const r = C.renderer.domElement.getBoundingClientRect();
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
  }, [x, y, z]);
}

async function clickWorld(page, x, y, z = 0) {
  const p = await worldToScreen(page, x, y, z);
  await page.mouse.move(p.x, p.y, { steps: 5 });
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(280);
}

async function boot(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas');
  await page.waitForTimeout(400);
  await page.click('#viewport canvas');
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(300);
  return page;
}

async function drawSideBox(page) {
  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('40,30');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(220);
  const corners = [[0, 0], [40, 0], [40, 30], [0, 30]];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    await page.keyboard.press('l');
    await clickWorld(page, a[0], a[1], 0);
    await page.keyboard.press('ArrowUp');
    const up = await worldToScreen(page, a[0], a[1], 14);
    await page.mouse.move(up.x, up.y, { steps: 4 });
    await page.keyboard.type('25');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(280);
    await clickWorld(page, b[0], b[1], 25);
    await page.waitForTimeout(200);
    await clickWorld(page, b[0], b[1], 0);
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(160);
  }
  await page.waitForTimeout(500);
}

function allowed(n) {
  return n === 0 || n === 40 || n === 30 || n === 25;
}

async function cornerReport(page) {
  return page.evaluate(() => {
    const pts = [];
    for (const sk of window.ChipCAD.getDrawnSketches()) {
      for (const p of sk.worldPoints || []) pts.push([p.x, p.y, p.z]);
    }
    return pts;
  });
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await boot(browser);
  await drawSideBox(page);
  const state = await page.evaluate(async () => (await fetch('/api/state')).json());
  const mesh = state.parts?.[0]?.mesh?.edges || [];
  const coords = [];
  for (let i = 0; i < mesh.length; i++) coords.push(mesh[i]);
  const sketchPts = await cornerReport(page);
  for (const p of sketchPts) coords.push(p[0], p[1], p[2]);
  const bad = coords.filter((n) => !allowed(n));
  record(
    'one-side box corners are exactly 0/40, 0/30, or 0/25',
    (state.parts || []).length === 1 && coords.length > 0 && bad.length === 0,
    JSON.stringify({ parts: (state.parts || []).length, bad: bad.slice(0, 8), samples: coords.slice(0, 12) }),
  );
  await page.context().close();

  let looseRuns = 0;
  const looseDetail = [];
  for (let run = 0; run < 10; run++) {
    const p = await boot(browser);
    await drawSideBox(p);
    const loose = await p.evaluate(() => window.ChipCAD.getDrawnSketches().filter((s) => !s.closed).length);
    const parts = await p.evaluate(async () => (await (await fetch('/api/state')).json()).parts.length);
    if (loose !== 0 || parts !== 1) {
      looseRuns++;
      looseDetail.push({ run, loose, parts });
    }
    await p.context().close();
  }
  record('one-side box leaves 0 loose sketches in 10 runs', looseRuns === 0, JSON.stringify(looseDetail));

  let escLoose = 0;
  const escDetail = [];
  for (let run = 0; run < 10; run++) {
    const p = await boot(browser);
    await p.keyboard.press('r');
    await clickWorld(p, 0, 0, 0);
    await p.keyboard.type('40,30');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(200);
    const corners = [[0, 0], [40, 0], [40, 30], [0, 30]];
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      await p.keyboard.press('l');
      await clickWorld(p, a[0], a[1], 0);
      await p.keyboard.press('ArrowUp');
      const up = await worldToScreen(p, a[0], a[1], 14);
      await p.mouse.move(up.x, up.y, { steps: 4 });
      await p.keyboard.type('25');
      await p.keyboard.press('Enter');
      await p.waitForTimeout(220);
      await clickWorld(p, b[0], b[1], 25);
      await p.keyboard.press('Escape');
      await p.waitForTimeout(80);
      await p.keyboard.press('l');
      await clickWorld(p, b[0], b[1], 25);
      await clickWorld(p, b[0], b[1], 0);
      await p.waitForTimeout(180);
    }
    await p.waitForTimeout(400);
    const loose = await p.evaluate(() => window.ChipCAD.getDrawnSketches().filter((s) => !s.closed).length);
    const parts = await p.evaluate(async () => (await (await fetch('/api/state')).json()).parts.length);
    if (loose !== 0 || parts !== 1) {
      escLoose++;
      escDetail.push({ run, loose, parts });
    }
    await p.context().close();
  }
  record('one-side box with Esc before each down-line leaves 0 loose sketches (10 runs)', escLoose === 0, JSON.stringify(escDetail));

  const solid = await boot(browser);
  await solid.keyboard.press('r');
  await clickWorld(solid, 0, 0, 0);
  await solid.keyboard.type('40,30');
  await solid.keyboard.press('Enter');
  await solid.waitForTimeout(180);
  await clickWorld(solid, 20, 15, 0);
  await solid.keyboard.press('p');
  await solid.keyboard.type('25');
  await solid.keyboard.press('Enter');
  await solid.waitForTimeout(400);
  const before = await solid.evaluate(() => window.ChipCAD.getDrawnSketches().length);
  await solid.keyboard.press('l');
  await clickWorld(solid, 0, 0, 25);
  await clickWorld(solid, 40, 0, 25);
  await solid.waitForTimeout(300);
  const after = await solid.evaluate(() => window.ChipCAD.getDrawnSketches().filter((s) => !s.closed).length);
  record('line on an existing solid edge creates no new sketch', after === 0 && before === 0, JSON.stringify({ before, after }));
  await solid.context().close();

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
