/**
 * Real keyboard UI checks for heads-up dimensions.
 * Rectangle 24 Tab 30 Enter, line 18 Tab 45 Enter, extrude 0.75 Enter.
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
  await page.waitForTimeout(80);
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

async function setInches(page) {
  await page.click('#btn-settings');
  await page.waitForTimeout(200);
  const unitsTab = page.locator('[data-sp-side="units"]');
  if (await unitsTab.count()) await unitsTab.click();
  await page.click('#unit-in');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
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
  await setInches(page);

  const autoVisible = await page.locator('#status-autodims').isVisible();
  record('Auto Dims is on the status bar', autoVisible, 'visible=' + autoVisible);
  if (autoVisible) await page.click('#status-autodims');

  await page.keyboard.press('r');
  await clickWorld(page, 40, 40, 0);
  const rectFields = await page.locator('#hud-dim-fields input').count();
  record('rectangle shows width and height fields', rectFields === 2, 'fields=' + rectFields);
  await page.keyboard.type('24', { delay: 15 });
  await page.keyboard.press('Tab');
  await page.keyboard.type('30', { delay: 15 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const rect = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    if (!sk) return null;
    return { w: Math.abs(sk.uMax - sk.uMin), h: Math.abs(sk.vMax - sk.vMin), dims: window.ChipCAD.getPlacedDims().length };
  });
  record('rectangle 24 Tab 30 Enter sizes the face', !!rect && Math.abs(rect.w - 24 * 25.4) < 1 && Math.abs(rect.h - 30 * 25.4) < 1, JSON.stringify(rect));
  record('Auto Dims keeps driving rectangle dimensions', !!rect && rect.dims >= 2, JSON.stringify(rect));

  await clickWorld(page, 40 + 12 * 25.4, 40 + 15 * 25.4, 0);
  await page.keyboard.press('p');
  await page.waitForTimeout(120);
  const extrudeFields = await page.locator('#hud-dim-fields input').count();
  record('extrude shows a distance field', extrudeFields >= 1, 'fields=' + extrudeFields);
  await page.keyboard.type('0.75', { delay: 15 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(450);
  const part = await page.evaluate(async () => {
    const st = await (await fetch('/api/state')).json();
    const p = (st.parts || [])[0];
    if (!p) return null;
    return { name: p.name, dz: (p.bbox_max?.[2] ?? 0) - (p.bbox_min?.[2] ?? 0) };
  });
  record('extrude 0.75 Enter creates a 0.75 in panel', !!part && Math.abs(part.dz - 0.75 * 25.4) < 1.2, JSON.stringify(part));

  await newProject(page);
  await setInches(page);
  await page.keyboard.press('l');
  await clickWorld(page, 20, 20, 0);
  await page.mouse.move((await worldToScreen(page, 60, 20, 0)).x, (await worldToScreen(page, 60, 20, 0)).y, { steps: 6 });
  await page.waitForTimeout(80);
  const lineFields = await page.locator('#hud-dim-fields input').count();
  record('line shows length and angle fields', lineFields === 2, 'fields=' + lineFields);
  await page.keyboard.type('18', { delay: 15 });
  await page.keyboard.press('Tab');
  await page.keyboard.type('45', { delay: 15 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const line = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    const pts = (sk && sk.worldPoints) ? sk.worldPoints.map((p) => [p.x, p.y, p.z]) : [];
    if (pts.length < 2) return { pts };
    const a = pts[pts.length - 2], b = pts[pts.length - 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
    return { len, ang, pts };
  });
  record('line 18 Tab 45 Enter sets length and angle', !!line && Math.abs(line.len - 18 * 25.4) < 1.5 && Math.abs(line.ang - 45) < 2, JSON.stringify(line));

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
