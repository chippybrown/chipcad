/**
 * Real-UI base cabinet for ChipCAD 0.1.46.
 * Mouse and keyboard only. Dimensions follow Kitchen Cabinets (4).sc:
 * 40 in wide, 24 in deep, 34.5 in to the counter, 18 mm panels, 4.5 in toe kick.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const ART = process.env.ARTIFACT_DIR || '/opt/cursor/artifacts';
const OUT = path.resolve('samples/kitchen-cabinet-ui-v1-0.1.46.chipcad');
const results = [];
const failures = [];

fs.mkdirSync(ART, { recursive: true });
fs.mkdirSync(path.join(ART, 'kitchen-cabinet-0146'), { recursive: true });
fs.mkdirSync(path.dirname(OUT), { recursive: true });

function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : ''));
  if (!ok) failures.push(name + (detail ? ': ' + detail : ''));
}

async function shot(page, name) {
  const file = path.join(ART, 'kitchen-cabinet-0146', name);
  await page.screenshot({ path: file });
  return file;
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
  let p = await worldToScreen(page, x, y, z);
  for (let i = 0; i < 5; i++) {
    const tag = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName || '', [p.x, p.y]);
    if (tag === 'CANVAS' && p.x > 280 && p.x < 1120 && p.y > 80 && p.y < 820) break;
    await page.keyboard.press('Shift+Z');
    await page.waitForTimeout(280);
    p = await worldToScreen(page, x, y, z);
    if (p.x < 280 || p.x > 1120 || p.y < 80 || p.y > 820) {
      await page.mouse.move(700, 450);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(700 - (p.x - 700), 450 - (p.y - 450), { steps: 8 });
      await page.mouse.up({ button: 'middle' });
      await page.waitForTimeout(120);
      p = await worldToScreen(page, x, y, z);
    }
  }
  await page.mouse.move(p.x, p.y, { steps: 6 });
  await page.waitForTimeout(60);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(140);
}

async function state(page) {
  return page.evaluate(async () => (await fetch('/api/state')).json());
}

async function newProject(page) {
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  await page.waitForTimeout(250);
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(400);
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

async function fit(page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Z');
  await page.waitForTimeout(450);
}

async function pickPlane(page, plane) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('r');
  await page.waitForTimeout(80);
  await page.click('#rect-hint-bar [data-sketch-plane="' + plane + '"]');
  await page.waitForTimeout(80);
}

async function drawTypedRect(page, x, y, z, size) {
  await clickWorld(page, x, y, z);
  await page.keyboard.type(size, { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(280);
}

async function extrudeSketch(page, x, y, z, dist) {
  await clickWorld(page, x, y, z);
  const tool = await page.evaluate(() => window.ChipCAD.getActiveTool());
  if (tool !== 'push_pull') await page.keyboard.press('p');
  await page.waitForTimeout(80);
  await page.keyboard.type(dist, { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(420);
}

async function renameLast(page, name) {
  const st = await state(page);
  const part = st.parts[st.parts.length - 1];
  if (!part) return null;
  await page.locator('.part-row[data-part-id="' + part.id + '"] .part-name').dblclick();
  await page.waitForTimeout(80);
  const input = page.locator('.part-rename-input');
  if (await input.count()) {
    await input.fill(name);
    await input.press('Enter');
    await page.waitForTimeout(250);
  }
  return part.id;
}

async function moveSelected(page, x, y, z, arrow, dist) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('m');
  await clickWorld(page, x, y, z);
  await page.keyboard.press(arrow);
  await page.keyboard.type(dist, { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(380);
}

async function selectPart(page, id) {
  await page.keyboard.press('Escape');
  await page.locator('.part-row[data-part-id="' + id + '"]').click();
  await page.waitForTimeout(80);
}

async function main() {
  const started = Date.now() - 1000;
  if (fs.existsSync(OUT)) fs.unlinkSync(OUT);
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas', { timeout: 20000 });
  await page.waitForTimeout(700);
  await page.click('#viewport canvas');
  await newProject(page);
  await setInches(page);

  const inch = 25.4;
  const thick = 18;
  const width = 40 * inch;
  const depth = 24 * inch;
  const height = 34.5 * inch;
  const toe = 4.5 * inch;
  const inner = width - 2 * thick;
  const innerIn = (inner / inch).toFixed(3);

  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, 0, 0, 0, '18mm,24"');
  await extrudeSketch(page, thick / 2, depth / 2, 0, '34.5"');
  let st = await state(page);
  record('left side is a Part', st.parts.length === 1, 'parts=' + st.parts.length);
  const leftId = await renameLast(page, 'Left Side');
  await shot(page, '01-left-side.png');

  await fit(page);
  await selectPart(page, leftId);
  await page.keyboard.press('m');
  await page.keyboard.down('Control');
  await clickWorld(page, thick / 2, depth / 2, height / 2);
  await page.keyboard.up('Control');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('39.291"', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(450);
  st = await state(page);
  record('right side copied with typed move', st.parts.length === 2, st.parts.map((p) => p.name).join(','));
  await renameLast(page, 'Right Side');
  await shot(page, '02-right-side.png');

  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, thick, 0, 0, innerIn + '",24"');
  await extrudeSketch(page, thick + inner / 2, depth / 2, 0, '18mm');
  st = await state(page);
  record('bottom panel created', st.parts.length === 3, 'parts=' + st.parts.length);
  const bottomId = await renameLast(page, 'Bottom');
  await selectPart(page, bottomId);
  await moveSelected(page, thick + inner / 2, depth / 2, thick / 2, 'ArrowUp', '4.5"');
  await shot(page, '03-bottom.png');

  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, thick, 0, 0, innerIn + '",4.5"');
  await extrudeSketch(page, thick + inner / 2, 0, toe / 2, '18mm');
  st = await state(page);
  record('toe kick created', st.parts.length === 4, 'parts=' + st.parts.length);
  const toeId = await renameLast(page, 'Toe Kick');
  await selectPart(page, toeId);
  await moveSelected(page, thick + inner / 2, 0, toe / 2, 'ArrowLeft', '3"');
  await shot(page, '04-toe-kick.png');

  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, thick, 0, 0, innerIn + '",4"');
  await extrudeSketch(page, thick + inner / 2, 2 * inch, 0, '18mm');
  const frontStretcher = await renameLast(page, 'Front Stretcher');
  await selectPart(page, frontStretcher);
  await moveSelected(page, thick + inner / 2, 2 * inch, thick / 2, 'ArrowUp', '33.791"');
  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, thick, depth - 4 * inch, 0, innerIn + '",4"');
  await extrudeSketch(page, thick + inner / 2, depth - 2 * inch, 0, '18mm');
  const backStretcher = await renameLast(page, 'Back Stretcher');
  await selectPart(page, backStretcher);
  await moveSelected(page, thick + inner / 2, depth - 2 * inch, thick / 2, 'ArrowUp', '33.791"');
  st = await state(page);
  record('top stretchers created', st.parts.length === 6, st.parts.map((p) => p.name).join(','));
  await shot(page, '05-stretchers.png');

  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, thick, 0, toe, innerIn + '",30"');
  await extrudeSketch(page, thick + inner / 2, 0, toe + 15 * inch, '6mm');
  st = await state(page);
  record('back created', st.parts.length === 7, 'parts=' + st.parts.length);
  const backId = await renameLast(page, 'Back');
  await selectPart(page, backId);
  await moveSelected(page, thick + inner / 2, 0, toe + 15 * inch, 'ArrowLeft', '23.764"');
  await shot(page, '06-back.png');

  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, thick, 0, 0, innerIn + '",23.5"');
  await extrudeSketch(page, thick + inner / 2, 11 * inch, 0, '18mm');
  const shelfId = await renameLast(page, 'Shelf');
  await selectPart(page, shelfId);
  await moveSelected(page, thick + inner / 2, 11 * inch, thick / 2, 'ArrowUp', '18"');
  st = await state(page);
  record('shelf created', st.parts.length === 8, 'parts=' + st.parts.length);
  await shot(page, '07-shelf.png');

  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, 0, 0, 0, '1.5",34.5"');
  await extrudeSketch(page, 0.75 * inch, 0, height / 2, '0.75"');
  await renameLast(page, 'Left Stile');
  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, width - 1.5 * inch, 0, 0, '1.5",34.5"');
  await extrudeSketch(page, width - 0.75 * inch, 0, height / 2, '0.75"');
  await renameLast(page, 'Right Stile');
  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, 1.5 * inch, 0, toe, (40 - 3) + '",1.5"');
  await extrudeSketch(page, width / 2, 0, toe + 0.75 * inch, '0.75"');
  await renameLast(page, 'Bottom Rail');
  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, 1.5 * inch, 0, height - 1.5 * inch, (40 - 3) + '",1.5"');
  await extrudeSketch(page, width / 2, 0, height - 0.75 * inch, '0.75"');
  const topRail = await renameLast(page, 'Top Rail');
  await selectPart(page, topRail);
  await moveSelected(page, width / 2, 0, height - 0.75 * inch, 'ArrowDown', '-0.791"');
  st = await state(page);
  const names = st.parts.map((p) => p.name);
  const wanted = ['Left Side', 'Right Side', 'Bottom', 'Toe Kick', 'Front Stretcher', 'Back Stretcher', 'Back', 'Shelf', 'Left Stile', 'Right Stile', 'Bottom Rail', 'Top Rail'];
  record('face frame and named parts', wanted.every((n) => names.includes(n)) && st.parts.length === 12, names.join(','));
  await shot(page, '08-face-frame.png');

  await fit(page);
  await shot(page, '09-finished.png');
  await page.screenshot({ path: path.join(ART, 'kitchen-cabinet-0146.png') });

  await page.keyboard.press('Control+Shift+S');
  await page.waitForSelector('#cc-save-folder', { timeout: 8000 });
  await shot(page, '10-save-dialog.png');
  await page.locator('#cc-save-folder').fill(path.dirname(OUT));
  await page.locator('#cc-save-name').fill(path.basename(OUT));
  await page.locator('.cc-saveas-modal [data-act="ok"]').click();
  await page.waitForTimeout(700);
  const saved = fs.existsSync(OUT) && fs.statSync(OUT).mtimeMs >= started;
  record('cabinet saved from the UI', saved, saved ? OUT : 'save did not write a new file');

  await newProject(page);
  await page.keyboard.press('Control+O');
  await page.waitForSelector('#cc-open-path', { timeout: 8000 });
  await page.locator('#cc-open-path').fill(OUT);
  await page.locator('.cc-open-modal [data-act="openpath"]').click();
  await page.waitForTimeout(800);
  st = await state(page);
  const reopened = (st.parts || []).map((p) => p.name);
  record('reopened cabinet keeps all 12 named Parts', wanted.every((n) => reopened.includes(n)) && reopened.length === 12, reopened.join(','));
  await fit(page);
  await shot(page, '11-reopened.png');

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, failures, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
