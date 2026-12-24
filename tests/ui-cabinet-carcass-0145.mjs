/**
 * Real-UI simplified kitchen carcass for ChipCAD 0.1.45.
 * Mouse and keyboard only. Builds two pantry sides, bottom, top, 3 shelves,
 * back, two face-frame stiles and two rails as separate named Parts.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const ART = process.env.ARTIFACT_DIR || '/opt/cursor/artifacts';
const results = [];

fs.mkdirSync(ART, { recursive: true });
fs.mkdirSync(path.join(ART, 'cabinet-carcass-0145'), { recursive: true });

function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : ''));
}

async function shot(page, name) {
  const file = path.join(ART, name);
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
  const p = await worldToScreen(page, x, y, z);
  const hit = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y);
    return el ? (el.id || el.tagName) : '';
  }, [p.x, p.y]);
  if (hit !== 'CANVAS') {
    await page.keyboard.press('Shift+Z');
    await page.waitForTimeout(350);
    const again = await worldToScreen(page, x, y, z);
    p.x = again.x;
    p.y = again.y;
  }
  for (let i = 0; i < 4; i++) {
    const tag = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName || '', [p.x, p.y]);
    if (tag === 'CANVAS' && p.x > 280 && p.x < 1120 && p.y > 80 && p.y < 820) break;
    await page.keyboard.press('Shift+Z');
    await page.waitForTimeout(250);
    let again = await worldToScreen(page, x, y, z);
    if (again.x < 280 || again.x > 1120 || again.y < 80 || again.y > 820) {
      await page.mouse.move(700, 450);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(700 - (again.x - 700), 450 - (again.y - 450), { steps: 10 });
      await page.mouse.up({ button: 'middle' });
      await page.waitForTimeout(150);
      again = await worldToScreen(page, x, y, z);
    }
    p.x = again.x;
    p.y = again.y;
  }
  await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.waitForTimeout(80);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(120);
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
  await page.waitForTimeout(500);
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
  await page.keyboard.type(size, { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(280);
}

async function extrudeSketch(page, x, y, z, dist) {
  await clickWorld(page, x, y, z);
  const tool = await page.evaluate(() => window.ChipCAD.getActiveTool());
  if (tool !== 'push_pull') await page.keyboard.press('p');
  await page.waitForTimeout(100);
  await page.keyboard.type(dist, { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(450);
}

async function partBox(page, id) {
  return page.evaluate((id) => {
    const C = window.ChipCAD;
    const entry = C.getPartMeshes().get(id);
    if (!entry) return null;
    const b = new C.THREE.Box3().setFromObject(entry.mesh);
    return { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] };
  }, id);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas', { timeout: 20000 });
  await page.waitForTimeout(800);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);
  await setInches(page);

  const inch = 25.4;
  const thick = 18;
  const depth = 24 * inch;
  const height = 82 * inch;
  const inner = 18 * inch;

  // Left pantry side on the ground: 18 mm by 24 in, extruded 82 in.
  await pickPlane(page, 'ground');
  await drawTypedRect(page, 0, 0, 0, '18mm,24"');
  let sketches = await page.evaluate(() => window.ChipCAD.getDrawnSketches().length);
  record('typed 18mm,24\" commits a rectangle', sketches === 1, 'sketches=' + sketches);
  await extrudeSketch(page, 9, depth / 2, 0, '82"');
  let st = await state(page);
  record('first panel becomes a Part', (st.parts || []).length === 1, 'parts=' + (st.parts || []).length);
  record('first panel is named Panel 1', st.parts?.[0]?.name === 'Panel 1', st.parts?.[0]?.name || '');

  // Typed mixed size after a solid already exists.
  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, thick + 8, depth + 20, 0, '18",6mm');
  const mixed = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    if (!sk) return null;
    return { w: Math.abs(sk.uMax - sk.uMin), h: Math.abs(sk.vMax - sk.vMin), n: [sk.normal.x, sk.normal.y, sk.normal.z] };
  });
  record('typed 18\",6mm commits after a solid exists', !!mixed && Math.abs(mixed.w - 18 * inch) < 1 && Math.abs(mixed.h - 6) < 0.2, JSON.stringify(mixed));
  await page.keyboard.press('Escape');
  await page.keyboard.press(' ');
  await clickWorld(page, thick + 8 + 9 * inch, depth + 23, 0);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(200);

  // Right pantry side.
  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, thick + inner, 0, 0, '18mm,24"');
  await extrudeSketch(page, thick + inner + 9, depth / 2, 0, '82"');
  st = await state(page);
  record('second side becomes its own Part', (st.parts || []).length === 2, 'parts=' + (st.parts || []).map((p) => p.name).join(','));

  // Bottom and top between the sides.
  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, thick, 0, 0, '18",24"');
  await extrudeSketch(page, thick + inner / 2, depth / 2, 0, '18mm');
  st = await state(page);
  const bottom = st.parts[st.parts.length - 1];
  record('bottom becomes a Part', (st.parts || []).length === 3, 'parts=' + st.parts.length);

  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, thick, 0, 0, '18",24"');
  await extrudeSketch(page, thick + inner / 2, depth / 2, 0, '18mm');
  st = await state(page);
  const top = st.parts[st.parts.length - 1];
  await page.keyboard.press('Escape');
  await page.locator('.part-row[data-part-id="' + top.id + '"]').click();
  await page.keyboard.press('m');
  await clickWorld(page, thick + inner / 2, depth / 2, 9);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('81.291"', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const topBox = await partBox(page, top.id);
  record('top moves up by typed distance', !!topBox && topBox.min[2] > 70 * inch, JSON.stringify(topBox));

  // Three shelves.
  const shelfZs = [20, 40, 60];
  for (const zIn of shelfZs) {
    await fit(page);
    await pickPlane(page, 'ground');
    await drawTypedRect(page, thick, 0, 0, '18",24"');
    await extrudeSketch(page, thick + inner / 2, depth / 2, 0, '18mm');
    st = await state(page);
    const shelf = st.parts[st.parts.length - 1];
    await page.keyboard.press('Escape');
    await page.locator('.part-row[data-part-id="' + shelf.id + '"]').click();
    await page.keyboard.press('m');
    await clickWorld(page, thick + inner / 2, depth / 2, 9);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.type(zIn + '"', { delay: 12 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(350);
    const box = await partBox(page, shelf.id);
    record('shelf moves to ' + zIn + ' in', !!box && Math.abs(box.min[2] - zIn * inch) < 8, JSON.stringify(box));
  }

  // Back on the front plane, then moved to the rear.
  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, 0, 0, 0, '18.709",82"');
  const backSk = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    return sk ? { n: [sk.normal.x, sk.normal.y, sk.normal.z], mode: window.ChipCAD.getSketchPlaneMode() } : null;
  });
  record('back rectangle is drawn on the front plane', !!backSk && Math.abs(backSk.n[1]) > 0.9, JSON.stringify(backSk));
  await extrudeSketch(page, inner / 2, 0, height / 2, '6mm');
  st = await state(page);
  const back = st.parts[st.parts.length - 1];
  record('back becomes a Part', (st.parts || []).length === 8, 'parts=' + st.parts.length + ' ' + (back && back.name));
  await page.keyboard.press('Escape');
  await page.locator('.part-row[data-part-id="' + back.id + '"]').click();
  await page.keyboard.press('m');
  await clickWorld(page, inner / 2, 0, height / 2);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('24"', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const backBox = await partBox(page, back.id);
  record('back moves to the rear by typed distance', !!backBox && backBox.min[1] > 20 * inch, JSON.stringify(backBox));

  // Face-frame stiles and rails on the front plane.
  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, 0, 0, 0, '1.5",82"');
  await extrudeSketch(page, 0.75 * inch, 0, height / 2, '0.75"');
  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, thick + inner - 0.75 * inch, 0, 0, '1.5",82"');
  await extrudeSketch(page, thick + inner, 0, height / 2, '0.75"');
  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, 1.5 * inch, 0, 0, '15.7",1.5"');
  await extrudeSketch(page, 9 * inch, 0, 0.75 * inch, '0.75"');
  await fit(page);
  await pickPlane(page, 'front');
  await drawTypedRect(page, 1.5 * inch, 0, height - 1.5 * inch, '15.7",1.5"');
  await extrudeSketch(page, 9 * inch, 0, height - 0.75 * inch, '0.75"');
  st = await state(page);
  record('stiles and rails become separate Parts', (st.parts || []).length === 12, 'parts=' + st.parts.length + ' ' + st.parts.map((p) => p.name).join(','));

  // Face plane: pick the front face of the left side and draw a small rectangle.
  await fit(page);
  await page.keyboard.press('r');
  await page.click('#rect-hint-bar [data-sketch-plane="face"]');
  await clickWorld(page, 9, 0, 40 * inch);
  const faceMode = await page.evaluate(() => window.ChipCAD.getSketchPlaneMode());
  record('Face plane locks onto a picked face', faceMode === 'face', 'mode=' + faceMode);
  await page.keyboard.press('Escape');

  // Names, rename, copy.
  const names = (st.parts || []).map((p) => p.name);
  record('panels use Panel names', names.every((n) => /^Panel \d+$/.test(n)), names.join(','));
  record('no Copy pile-up in default names', names.every((n) => !/Copy/.test(n)), names.join(','));

  await page.locator('.part-row[data-part-id] .part-name').first().dblclick();
  await page.waitForTimeout(100);
  const rename = page.locator('.part-rename-input');
  record('double-click opens rename', await rename.count() === 1, 'inputs=' + await rename.count());
  if (await rename.count()) {
    await rename.fill('Pantry Side L');
    await rename.press('Enter');
    await page.waitForTimeout(300);
  }
  st = await state(page);
  record('rename sticks', (st.parts || []).some((p) => p.name === 'Pantry Side L'), (st.parts || []).map((p) => p.name).join(','));

  const beforeCopy = (await state(page)).parts.length;
  await fit(page);
  await page.keyboard.press(' ');
  await clickWorld(page, thick + inner + 9, depth / 2, 40 * inch);
  await page.keyboard.press('m');
  await page.keyboard.down('Control');
  await clickWorld(page, thick + inner + 9, depth / 2, 40 * inch);
  await page.keyboard.up('Control');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('4"', { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(450);
  st = await state(page);
  const copyNames = st.parts.map((p) => p.name);
  record('move copy adds a Part without a Copy suffix', st.parts.length === beforeCopy + 1 && copyNames.every((n) => !/Copy/.test(n)), copyNames.join(','));

  // Move with nothing under the cursor reports failure.
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.ChipCAD.clearSelection());
  await page.keyboard.press('m');
  await clickWorld(page, -8 * inch, -8 * inch, 0);
  const toast = await page.locator('#toast').textContent();
  record('move reports failure when nothing is selected', /Move failed/.test(toast || ''), toast || '');

  await fit(page);
  await shot(page, 'cabinet-carcass-0145.png');
  await page.screenshot({ path: path.join(ART, 'cabinet-carcass-0145', 'finished.png') });

  // Constraint glyphs on the last drawn rectangle, before it is extruded.
  await fit(page);
  await pickPlane(page, 'ground');
  await drawTypedRect(page, 0, depth + 40, 0, '6",4"');
  const cons = await page.evaluate(() => window.ChipCAD.getSketchConstraints());
  const glyphs = await page.locator('.constraint-glyph').count();
  record('axis rectangle gets H/V constraint glyphs', cons.some((c) => c.type === 'horizontal' || c.type === 'vertical') && glyphs > 0, 'constraints=' + cons.length + ' glyphs=' + glyphs);
  if (glyphs > 0) {
    await page.keyboard.press('Escape');
    await page.keyboard.press(' ');
    await page.waitForTimeout(80);
    await page.locator('.constraint-glyph').first().click();
    await page.waitForTimeout(80);
    const selected = await page.evaluate(() => window.ChipCAD.getSelectedConstraintId && window.ChipCAD.getSelectedConstraintId());
    await page.keyboard.press('Delete');
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => window.ChipCAD.getSketchConstraints().length);
    record('selected constraint glyph can be deleted', !!selected && after < cons.length, 'before=' + cons.length + ' after=' + after + ' selected=' + selected);
  } else {
    record('selected constraint glyph can be deleted', false, 'no glyph');
  }

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
