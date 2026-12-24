/**
 * Auto Dims on a new rectangle are driving dimensions.
 * Editing one to 24 changes that edge to 24.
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
  await page.mouse.move(p.x, p.y, { steps: 6 });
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
  await page.waitForTimeout(300);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas');
  await page.waitForTimeout(700);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);
  await page.click('#btn-settings');
  await page.waitForTimeout(150);
  const unitsTab = page.locator('[data-sp-side="units"]');
  if (await unitsTab.count()) await unitsTab.click();
  await page.click('#unit-in');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);

  const autoOn = await page.locator('#status-autodims').evaluate((el) => el.classList.contains('active'));
  if (!autoOn) await page.click('#status-autodims');

  await page.keyboard.press('r');
  await page.click('#rect-hint-bar [data-rect-kind="center"]');
  await clickWorld(page, 0, 0, 0);
  const start = await worldToScreen(page, 0, 0, 0);
  const end = await worldToScreen(page, 40, 30, 0);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.waitForTimeout(80);
  const liveFields = await page.locator('#hud-dim-fields input').count();
  const liveVisible = await page.locator('#hud-dim-fields').isVisible();
  record('live width and height stay visible while dragging', liveVisible && liveFields === 2, 'fields=' + liveFields);
  await page.mouse.up();
  await page.waitForTimeout(80);
  await page.keyboard.type('8.5,8.5', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);

  const dims = await page.evaluate(() => window.ChipCAD.getPlacedDims());
  const labels = await page.locator('.placed-dim-badge .dim-val').allTextContents();
  record('center rectangle Auto Dims are driving, not parenthesized', dims.length >= 2 && dims.every((d) => d.mode === 'driving') && labels.every((t) => !t.includes('(')), JSON.stringify({ dims, labels }));

  const badge = page.locator('.placed-dim-badge').first();
  await badge.dblclick();
  await page.waitForTimeout(80);
  const editor = page.locator('.placed-dim-badge input, .dim-edit-input, input.dim-val-input');
  if (await editor.count()) {
    await editor.first().fill('24');
    await editor.first().press('Enter');
  } else {
    await page.keyboard.type('24');
    await page.keyboard.press('Enter');
  }
  await page.waitForTimeout(300);
  const sized = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().find((s) => s.kind === 'rect');
    if (!sk) return null;
    return { w: Math.abs(sk.uMax - sk.uMin), h: Math.abs(sk.vMax - sk.vMin), centered: !!sk.centered };
  });
  const edge24 = sized && (Math.abs(sized.w - 24 * 25.4) < 1.2 || Math.abs(sized.h - 24 * 25.4) < 1.2);
  record('editing a driving dimension to 24 changes the edge to 24', !!edge24, JSON.stringify(sized));

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
