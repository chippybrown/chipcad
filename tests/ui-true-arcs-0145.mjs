/**
 * Real-UI check that ChipCAD circles and arcs stay true CAD curves.
 * Mouse and keyboard only.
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
  await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.waitForTimeout(70);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(120);
}

async function newProject(page) {
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  await page.waitForTimeout(250);
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(350);
}

function curveRecord(sk) {
  if (!sk) return null;
  return {
    kind: sk.kind,
    radius: sk.radius,
    hasPoints: Array.isArray(sk.points) && sk.points.length > 0,
    hasWorldPoints: Array.isArray(sk.worldPoints) && sk.worldPoints.length > 0,
    arcSeg: (sk.segments || []).some((s) => s.kind === 'arc'),
  };
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas', { timeout: 20000 });
  await page.waitForTimeout(700);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);

  await page.keyboard.press('c');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type('15', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  let sketches = await page.evaluate(() => window.ChipCAD.getDrawnSketches().map((sk) => ({
    kind: sk.kind, radius: sk.radius, points: sk.points || null, worldPoints: sk.worldPoints || null,
  })));
  const circle = sketches.find((sk) => sk.kind === 'circle');
  record('typed circle radius stays a true circle', !!circle && Math.abs(circle.radius - 15) < 0.2 && !circle.points && !circle.worldPoints, JSON.stringify(circle || sketches));

  await page.keyboard.press('Escape');
  await page.keyboard.press('c');
  await clickWorld(page, 80, 0, 0);
  await page.keyboard.type('40d', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  sketches = await page.evaluate(() => window.ChipCAD.getDrawnSketches().map((sk) => ({ kind: sk.kind, radius: sk.radius, u: sk.u })));
  const dia = sketches.find((sk) => sk.kind === 'circle' && Math.abs((sk.radius || 0) - 20) < 0.3);
  record('typed diameter with d sets circle radius', !!dia, JSON.stringify(sketches));

  await page.keyboard.press('Escape');
  await page.keyboard.press('c');
  await clickWorld(page, 0, 80, 0);
  await page.keyboard.type('24s', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  const afterS = await page.evaluate(() => window.ChipCAD.getDrawnSketches().map((sk) => sk.kind));
  const pill = await page.locator('#vcb-pill').textContent();
  record('typed s does not facet a circle', afterS.every((k) => k === 'circle') && afterS.length === 2 && /Invalid/.test(pill || ''), afterS.join(',') + ' pill=' + pill);

  await newProject(page);
  await page.keyboard.press('a');
  await clickWorld(page, -30, 0, 0);
  await clickWorld(page, 30, 0, 0);
  await clickWorld(page, 0, 20, 0);
  await page.waitForTimeout(250);
  const arc = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    if (!sk) return null;
    return {
      kind: sk.kind,
      radius: sk.radius,
      sweep: sk.sweep,
      hasPoints: Array.isArray(sk.points) && sk.points.length > 0,
      hasWorldPoints: Array.isArray(sk.worldPoints) && sk.worldPoints.length > 0,
      arcSeg: (sk.segments || []).some((s) => s.kind === 'arc'),
    };
  });
  record('arc is stored as a true arc, not polygon segments', !!arc && (arc.kind === 'arc' || arc.kind === 'circle') && arc.arcSeg && !arc.hasPoints && !arc.hasWorldPoints, JSON.stringify(arc));

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
