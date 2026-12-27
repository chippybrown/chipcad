/**
 * Real-UI attempt to start the kitchen-cabinets-4 carcass in ChipCAD 0.1.44.
 * Simplified layout from Chip's rendered views: pantry, base left of the range,
 * microwave box, uppers, face-frame strips. Range and fridge are placeholder boxes.
 * Mouse and keyboard only. Records every blocker.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const ART = process.env.ARTIFACT_DIR || '/opt/cursor/artifacts';
const blockers = [];
const notes = [];

fs.mkdirSync(path.join(ART, 'cabinet-carcass-0144'), { recursive: true });

function block(severity, msg) {
  blockers.push({ severity, msg });
  console.log('BLOCKER', severity, msg);
}
function note(msg) {
  notes.push(msg);
  console.log('NOTE', msg);
}

async function shot(page, name) {
  try { await page.screenshot({ path: path.join(ART, 'cabinet-carcass-0144', name) }); }
  catch (err) { console.log('screenshot failed', name, err.message); }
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
  await page.mouse.move(p.x, p.y, { steps: 10 });
  await page.waitForTimeout(120);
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

async function drawRect(page, x, y, size) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('r');
  await page.waitForTimeout(80);
  await clickWorld(page, x, y, 0);
  await page.keyboard.type(size, { delay: 15 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(280);
}

async function pushPullSelected(page, dist) {
  await page.keyboard.press('p');
  await page.waitForTimeout(120);
  await page.keyboard.type(dist, { delay: 15 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
}

async function fit(page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Z');
  await page.waitForTimeout(600);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas', { timeout: 20000 });
  await page.waitForTimeout(900);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);
  await setInches(page);
  await shot(page, '01-start.png');

  // Pantry left side: 24 in deep, 18 mm thick, 82 in tall. Draw the footprint, then Push/Pull up.
  await drawRect(page, 0, 0, '24",18mm');
  let st = await state(page);
  if (!(st.sketches || []).length) block('high', 'Could not draw the pantry side footprint 24 in by 18 mm.');
  await clickWorld(page, 12 * 25.4, 9, 0);
  await pushPullSelected(page, '82"');
  st = await state(page);
  if (!(st.parts || []).length) block('high', 'Push/Pull of the pantry side footprint did not create a Part.');
  else note('Pantry side part count ' + st.parts.length);
  await fit(page);
  await shot(page, '02-pantry-side.png');

  // Second pantry side, moved  the pantry width. Try Move copy along red.
  await page.keyboard.press(' ');
  await clickWorld(page, 12 * 25.4, 9, 40);
  await page.keyboard.press('m');
  await page.keyboard.down('Control');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.up('Control');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('18"', { delay: 15 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  st = await state(page);
  if ((st.parts || []).length < 2) block('high', 'Move+Ctrl did not copy the pantry side into a second Part.');
  else note('After pantry side copy, parts=' + st.parts.length);
  await fit(page);
  await shot(page, '03-pantry-sides.png');

  // Pantry back: thin panel behind the sides.
  await drawRect(page, 0, 24 * 25.4, '18",6mm');
  await clickWorld(page, 9 * 25.4, 24 * 25.4 + 3, 0);
  await pushPullSelected(page, '82"');
  st = await state(page);
  note('After pantry back attempt, parts=' + (st.parts || []).length + ' sketches=' + (st.sketches || []).length);
  await fit(page);
  await shot(page, '04-pantry-back.png');

  // One pantry shelf between the sides.
  await drawRect(page, 18, 0, '17.3",24"');
  await clickWorld(page, 18 + 8 * 25.4, 12 * 25.4, 0);
  await pushPullSelected(page, '18mm');
  await page.keyboard.press(' ');
  await clickWorld(page, 18 + 8 * 25.4, 12 * 25.4, 9);
  await page.keyboard.press('m');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('12"', { delay: 15 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  st = await state(page);
  note('After one pantry shelf, parts=' + (st.parts || []).length);
  await fit(page);
  await shot(page, '05-pantry-shelf.png');

  // Base cabinet left of the range: 36 in? Use a 24 in deep, 34.5 in counter box simplified as sides.
  const baseX = 22 * 25.4;
  await drawRect(page, baseX, 0, '18mm,24"');
  await clickWorld(page, baseX + 9, 12 * 25.4, 0);
  await pushPullSelected(page, '34.5"');
  st = await state(page);
  note('After base side, parts=' + (st.parts || []).length);
  await shot(page, '06-base-side.png');

  // Microwave box above the range: shallow box.
  await drawRect(page, baseX + 40 * 25.4, 0, '30",12"');
  await clickWorld(page, baseX + 40 * 25.4 + 15 * 25.4, 6 * 25.4, 0);
  await pushPullSelected(page, '18"');
  await page.keyboard.press(' ');
  await clickWorld(page, baseX + 40 * 25.4 + 15 * 25.4, 6 * 25.4, 20);
  await page.keyboard.press('m');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('54"', { delay: 15 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  st = await state(page);
  note('After microwave box attempt, parts=' + (st.parts || []).length);
  await fit(page);
  await shot(page, '07-microwave.png');

  // Face-frame stile on the pantry front.
  await drawRect(page, 0, -1.5 * 25.4, '1.5",82"');
  await clickWorld(page, 0.75 * 25.4, -0.75 * 25.4, 0);
  await pushPullSelected(page, '0.75"');
  st = await state(page);
  note('After face-frame stile attempt, parts=' + (st.parts || []).length);
  await fit(page);
  await shot(page, '08-face-frame.png');

  // Placeholder range and fridge as simple boxes, matching the rendered views.
  await drawRect(page, baseX + 28 * 25.4, 0, '30",24"');
  await clickWorld(page, baseX + 43 * 25.4, 12 * 25.4, 0);
  await pushPullSelected(page, '36"');
  await drawRect(page, baseX + 62 * 25.4, 0, '36",30"');
  await clickWorld(page, baseX + 80 * 25.4, 15 * 25.4, 0);
  await pushPullSelected(page, '70"');
  st = await state(page);
  note('Final parts=' + (st.parts || []).length + ' sketches=' + (st.sketches || []).length);
  await fit(page);
  await shot(page, '09-layout.png');

  const names = (st.parts || []).map((p) => p.name);
  if (names.some((n) => /assembly/i.test(n || ''))) block('medium', 'A created part was named Assembly.');
  if ((st.parts || []).length < 6) block('high', 'Simplified carcass ended with fewer than 6 Parts: ' + (st.parts || []).length);

  const report = { blockers, notes, parts: (st.parts || []).map((p) => ({ id: p.id, name: p.name })) };
  fs.writeFileSync(path.join(ART, 'cabinet-carcass-0144', 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
