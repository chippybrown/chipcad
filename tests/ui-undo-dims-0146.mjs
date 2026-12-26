/**
 * 0.1.46 real-mouse checks: undo, inline draw dims, orphan dims,
 * dimension selection, and SketchUp blue-axis line locking.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const ART = process.env.ARTIFACT_DIR || '/opt/cursor/artifacts';
const results = [];
fs.mkdirSync(ART, { recursive: true });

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
  await page.waitForTimeout(40);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(80);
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

async function ensureAutoDims(page) {
  const on = await page.locator('#status-autodims').evaluate((el) => el.classList.contains('active'));
  if (!on) await page.click('#status-autodims');
}

async function drawRect(page, x, y, typed) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('r');
  await clickWorld(page, x, y, 0);
  await page.keyboard.type(typed, { delay: 8 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(220);
}

async function sceneCounts(page) {
  return page.evaluate(() => ({
    sketches: window.ChipCAD.getDrawnSketches().length,
    dims: window.ChipCAD.getPlacedDims().map((d) => ({ id: d.id, mode: d.mode, sketchId: d.sketchId })),
    selected: window.ChipCAD.getSelection().dimIds || [],
  }));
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
  await ensureAutoDims(page);

  await drawRect(page, 20, 20, '40,30');
  await drawRect(page, 90, 20, '40,30');
  let counts = await sceneCounts(page);
  record('two rectangles are on the canvas', counts.sketches === 2, JSON.stringify(counts));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(250);
  counts = await sceneCounts(page);
  record('Ctrl+Z removes the second rectangle', counts.sketches === 1, JSON.stringify(counts));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(250);
  counts = await sceneCounts(page);
  record('second Ctrl+Z removes the first rectangle', counts.sketches === 0 && counts.dims.length === 0, JSON.stringify(counts));
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(250);
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(250);
  counts = await sceneCounts(page);
  record('Ctrl+Y restores both rectangles', counts.sketches === 2, JSON.stringify(counts));

  await newProject(page);
  await ensureAutoDims(page);
  await page.keyboard.press('r');
  await clickWorld(page, 10, 10, 0);
  const end = await worldToScreen(page, 50, 40, 0);
  await page.mouse.move(end.x, end.y, { steps: 10 });
  await page.waitForTimeout(120);
  const live = await page.evaluate(() => {
    const fields = [...document.querySelectorAll('#hud-dim-fields input')].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.hudField, x: r.left, y: r.top, w: r.width };
    });
    const bubble = document.querySelector('.hud-dim-field span');
    return { fields, bubble: !!bubble, visible: !document.getElementById('hud-dim-fields')?.classList.contains('hidden') };
  });
  const separated = live.fields.length === 2 && Math.hypot(live.fields[0].x - live.fields[1].x, live.fields[0].y - live.fields[1].y) > 24;
  record('rectangle live dims sit on the dimension lines', live.visible && separated && !live.bubble, JSON.stringify(live));
  await page.screenshot({ path: ART + '/inline_rectangle_dims.png' });
  await page.keyboard.press('Tab');
  await page.waitForTimeout(60);
  const focused = await page.evaluate(() => document.activeElement?.dataset?.hudField || '');
  record('Tab focuses an inline dimension field', focused === 'width' || focused === 'height', focused);
  await page.keyboard.press('Escape');
  await page.mouse.up();

  await newProject(page);
  await ensureAutoDims(page);
  await drawRect(page, 15, 15, '36,24');
  counts = await sceneCounts(page);
  const beforeDelete = counts.dims.length;
  await page.keyboard.press(' ');
  await clickWorld(page, 33, 27, 0);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  counts = await sceneCounts(page);
  const refs = counts.dims.filter((d) => d.mode === 'reference');
  record('deleting a rectangle removes its Auto Dims', beforeDelete >= 2 && counts.sketches === 0 && counts.dims.length === 0 && refs.length === 0, JSON.stringify({ beforeDelete, counts }));
  await page.screenshot({ path: ART + '/deleted_rectangle_no_orphan_dims.png' });
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  counts = await sceneCounts(page);
  record('Ctrl+Z restores the rectangle and its dimensions', counts.sketches === 1 && counts.dims.length >= 2 && counts.dims.every((d) => d.mode === 'driving'), JSON.stringify(counts));

  const badge = page.locator('.placed-dim-badge').first();
  await badge.click();
  await page.waitForTimeout(80);
  counts = await sceneCounts(page);
  const selectedClass = await page.locator('.placed-dim-badge.dim-selected').count();
  record('clicking a dimension selects and highlights it', counts.selected.length === 1 && selectedClass >= 1, JSON.stringify({ selected: counts.selected, selectedClass }));
  await page.screenshot({ path: ART + '/dimension_selected.png' });

  await badge.click({ button: 'right' });
  await page.waitForTimeout(80);
  const menuText = await page.locator('.dim-ctx-menu').innerText().catch(() => '');
  record('right-click on a dimension offers edit, mode, and delete', /Edit value/.test(menuText) && /Make reference/.test(menuText) && /Delete/.test(menuText), menuText);
  await page.keyboard.press('Escape');

  await badge.dblclick();
  await page.waitForTimeout(80);
  const editor = page.locator('.placed-dim-badge input');
  record('double-click opens the dimension value editor', await editor.count() > 0, 'editors=' + await editor.count());
  await page.keyboard.press('Escape');

  const box = await badge.boundingBox();
  await page.mouse.move(box.x - 30, box.y - 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 30, box.y + box.height + 30, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  counts = await sceneCounts(page);
  record('window selection includes the dimension', counts.selected.length >= 1, JSON.stringify(counts.selected));

  const dimCount = counts.dims.length;
  await page.keyboard.press('Delete');
  await page.waitForTimeout(250);
  counts = await sceneCounts(page);
  record('Delete removes the selected dimension', counts.dims.length === dimCount - 1, JSON.stringify(counts));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(300);
  counts = await sceneCounts(page);
  record('Ctrl+Z restores the deleted dimension', counts.dims.length === dimCount, JSON.stringify(counts));

  await newProject(page);
  await drawRect(page, 0, 0, '40,30');
  const corner = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().find((s) => s.kind === 'rect');
    if (!sk) return null;
    const C = window.ChipCAD;
    const p = C.uvToWorld(sk, sk.uMax, sk.vMax, 0);
    return { x: p.x, y: p.y, z: p.z };
  });
  await page.keyboard.press('l');
  await clickWorld(page, corner.x, corner.y, corner.z);
  await page.keyboard.press('ArrowUp');
  const up = await worldToScreen(page, corner.x, corner.y, corner.z + 25);
  await page.mouse.move(up.x, up.y, { steps: 12 });
  await page.waitForTimeout(150);
  const locked = await page.evaluate(() => {
    const badge = document.getElementById('snap-badge')?.textContent || '';
    const len = document.querySelector('#hud-dim-fields input[data-hud-field="length"]')?.value || '';
    return { badge, len };
  });
  const liveLen = parseFloat(String(locked.len).replace(/[^\d.-]/g, ''));
  record('Up arrow locks On Blue Axis and length updates live', /Blue Axis/.test(locked.badge) && liveLen > 1 && liveLen < 500, JSON.stringify(locked));
  await page.screenshot({ path: ART + '/blue_axis_lock_live_length.png' });
  await page.mouse.click(up.x, up.y);
  await page.waitForTimeout(80);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  const clicked = await page.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    const pts = (sk?.worldPoints || []).map((p) => [p.x, p.y, p.z]);
    return pts;
  });
  const dz = clicked.length >= 2 ? Math.abs(clicked[clicked.length - 1][2] - clicked[0][2]) : 0;
  record('click commits the blue-axis line at the live height', dz > 1 && dz < 500, JSON.stringify({ dz, clicked }));

  await page.keyboard.press('l');
  await clickWorld(page, 0, corner.y, 0);
  await page.keyboard.press('ArrowUp');
  const up18 = await worldToScreen(page, 0, corner.y, 18);
  await page.mouse.move(up18.x, up18.y, { steps: 8 });
  await page.waitForTimeout(80);
  await page.keyboard.type('18', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  const typed = await page.evaluate(() => {
    const lines = window.ChipCAD.getDrawnSketches().filter((s) => (s.worldPoints || []).length >= 2);
    const sk = lines[lines.length - 1];
    const pts = (sk?.worldPoints || []).map((p) => [p.x, p.y, p.z]);
    const a = pts[0], b = pts[pts.length - 1];
    return a && b ? { dz: Math.abs(b[2] - a[2]), dx: Math.abs(b[0] - a[0]), dy: Math.abs(b[1] - a[1]), pts } : null;
  });
  record('typed 18 Enter commits an 18 mm vertical line', !!typed && Math.abs(typed.dz - 18) < 0.6 && typed.dx < 0.6 && typed.dy < 0.6, JSON.stringify(typed));

  const top = await page.evaluate(() => {
    const lines = window.ChipCAD.getDrawnSketches().filter((s) => (s.worldPoints || []).length >= 2);
    const sk = lines[lines.length - 1];
    const p = sk.worldPoints[sk.worldPoints.length - 1];
    return { x: p.x, y: p.y, z: p.z };
  });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(80);
  await page.keyboard.press('l');
  const topSc = await worldToScreen(page, top.x, top.y, top.z);
  await page.mouse.move(topSc.x, topSc.y, { steps: 8 });
  await page.waitForTimeout(120);
  const endpointBadge = await page.evaluate(() => document.getElementById('snap-badge')?.textContent || '');
  record('next line snaps to the vertical endpoint', /Endpoint/.test(endpointBadge), endpointBadge);
  await page.mouse.click(topSc.x, topSc.y);
  await page.waitForTimeout(60);
  const chain = await worldToScreen(page, top.x + 20, top.y, top.z);
  await page.mouse.move(chain.x, chain.y, { steps: 6 });
  await page.mouse.click(chain.x, chain.y);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  const chained = await page.evaluate((z) => {
    const sk = window.ChipCAD.getDrawnSketches().slice(-1)[0];
    const p = sk?.worldPoints?.[0];
    return p ? Math.abs(p.z - z) : 99;
  }, top.z);
  record('chained line starts at the vertical endpoint', chained < 0.8, 'dz=' + chained);
  await page.screenshot({ path: ART + '/blue_axis_chain_from_endpoint.png' });

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
