/**
 * 0.1.54: coplanar merge, single Push/Pull input, circle host solid,
 * and zero page errors across Offset / Move / Rotate / Tape / Arc.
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
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(220);
}

async function boot(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err && err.message ? err.message : err)));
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
  await page.waitForTimeout(280);
  page._errors = errors;
  return page;
}

async function drawRect(page, size = '40,30') {
  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0);
  await page.keyboard.type(size);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
}

async function drawCross(page) {
  await page.keyboard.press('l');
  await clickWorld(page, 0, 0, 0);
  await clickWorld(page, 40, 30, 0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(180);
}

function visibleInputs() {
  return [...document.querySelectorAll('input')].filter((el) => {
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0 && el.offsetParent !== null;
  }).map((el) => ({ id: el.id, label: el.getAttribute('aria-label') || '', value: el.value }));
}

async function sketchGeom(page) {
  return page.evaluate(() => {
    const sketches = window.ChipCAD.getDrawnSketches();
    const closed = sketches.filter((s) => s.closed);
    const segs = [];
    for (const sk of sketches) {
      const world = window.ChipCAD.sketchWorldSegments ? window.ChipCAD.sketchWorldSegments(sk) : [];
      for (const seg of world) segs.push(seg);
    }
    const diagonal = segs.some((seg) => {
      const a = seg.a, b = seg.b;
      const d1 = Math.hypot(a[0] - 0, a[1] - 0, a[2] - 0) < 0.8 && Math.hypot(b[0] - 40, b[1] - 30, b[2] - 0) < 0.8;
      const d2 = Math.hypot(b[0] - 0, b[1] - 0, b[2] - 0) < 0.8 && Math.hypot(a[0] - 40, a[1] - 30, a[2] - 0) < 0.8;
      return d1 || d2;
    });
    const dots = document.querySelectorAll('.inference-acquired-dot').length;
    const woken = window.ChipCAD.acquiredDots();
    return { closed: closed.length, kinds: closed.map((s) => s.kind), diagonal, dots, woken, sketches: sketches.length };
  });
}

async function main() {
  const browser = await chromium.launch({ headless: true });

  const erase = await boot(browser);
  await drawRect(erase, '40,30');
  await drawCross(erase);
  const split = await sketchGeom(erase);
  await erase.keyboard.press('e');
  await clickWorld(erase, 20, 15, 0);
  await erase.waitForTimeout(280);
  const afterErase = await sketchGeom(erase);
  record(
    'eraser merges the split rectangle and clears snap dots',
    split.closed >= 2 && afterErase.closed === 1 && !afterErase.diagonal && afterErase.dots === 0 && afterErase.woken === 0 && erase._errors.length === 0,
    JSON.stringify({ split, afterErase, errors: erase._errors }),
  );
  await erase.context().close();

  const del = await boot(browser);
  await drawRect(del, '40,30');
  await drawCross(del);
  await del.keyboard.press(' ');
  await clickWorld(del, 20, 15, 0);
  await del.keyboard.press('Delete');
  await del.waitForTimeout(280);
  const afterDel = await sketchGeom(del);
  await del.keyboard.press('Control+z');
  await del.waitForTimeout(350);
  const afterUndo = await sketchGeom(del);
  record(
    'delete merges coplanar faces and undo leaves no snap dots',
    afterDel.closed === 1 && !afterDel.diagonal && afterDel.dots === 0 && afterUndo.dots === 0 && afterUndo.woken === 0 && del._errors.length === 0,
    JSON.stringify({ afterDel, afterUndo, errors: del._errors }),
  );
  await del.context().close();

  const pp = await boot(browser);
  await drawRect(pp, '40,30');
  await clickWorld(pp, 20, 15, 0);
  await pp.keyboard.press('p');
  await pp.keyboard.type('16');
  await pp.keyboard.press('Enter');
  await pp.waitForTimeout(450);
  await pp.keyboard.press('Shift+Z');
  await pp.waitForTimeout(200);
  const topZ = await pp.evaluate(() => {
    const part = window.ChipCAD.getState()?.parts?.[0];
    return part && part.bbox_max ? part.bbox_max[2] : 16;
  });
  await pp.keyboard.press('p');
  const face = await worldToScreen(pp, 20, 15, topZ);
  await pp.mouse.click(face.x, face.y);
  await pp.waitForTimeout(160);
  const inputs = await pp.evaluate(visibleInputs);
  const distInputs = inputs.filter((el) => /dist|distance/i.test(el.label + el.id) || el.id === 'pp-dist');
  const before = await pp.evaluate(() => {
    const part = window.ChipCAD.getState()?.parts?.[0];
    return part ? JSON.stringify(part.base || part) : '';
  });
  await pp.mouse.move(face.x, face.y - 50, { steps: 8 });
  await pp.waitForTimeout(180);
  const live = await pp.evaluate(() => {
    const hud = [...document.querySelectorAll('#hud-dim-fields input')].map((el) => el.value);
    const delta = window.ChipCADPP && window.ChipCADPP.getDelta ? window.ChipCADPP.getDelta() : null;
    return { hud, delta };
  });
  await pp.mouse.down();
  await pp.mouse.move(face.x, face.y - 80, { steps: 8 });
  await pp.mouse.up();
  await pp.waitForTimeout(350);
  record(
    'push pull has one distance input and mouse move changes the live distance',
    distInputs.length === 1 && Math.abs(Number(live.delta) || 0) > 0 && pp._errors.length === 0,
    JSON.stringify({ inputs, distInputs, live, before, errors: pp._errors }),
  );
  await pp.context().close();

  const cir = await boot(browser);
  await drawRect(cir, '40,30');
  await clickWorld(cir, 20, 15, 0);
  await cir.keyboard.press('p');
  await cir.keyboard.type('16');
  await cir.keyboard.press('Enter');
  await cir.waitForTimeout(450);
  await cir.keyboard.press('Shift+Z');
  await cir.waitForTimeout(220);
  const partsBefore = await cir.evaluate(() => (window.ChipCAD.getState()?.parts || []).length);
  await cir.keyboard.press('c');
  const center = await worldToScreen(cir, 20, 0, 8);
  await cir.mouse.click(center.x, center.y);
  await cir.waitForTimeout(120);
  await cir.mouse.move(center.x + 36, center.y, { steps: 6 });
  await cir.waitForTimeout(140);
  const labels = await cir.evaluate(() => {
    const inputs = [...document.querySelectorAll('#hud-dim-fields input')];
    const canvas = document.querySelector('#viewport canvas').getBoundingClientRect();
    return inputs.map((el) => {
      const r = el.getBoundingClientRect();
      return { text: el.value, label: el.getAttribute('aria-label'), top: r.top, left: r.left, canvasTop: canvas.top };
    });
  });
  await cir.mouse.click(center.x + 36, center.y);
  await cir.waitForTimeout(280);
  await cir.keyboard.press('p');
  await clickWorld(cir, 20, 0, 8);
  await cir.waitForTimeout(120);
  await cir.keyboard.type('6');
  await cir.keyboard.press('Enter');
  await cir.waitForTimeout(450);
  const partsAfter = await cir.evaluate(() => (window.ChipCAD.getState()?.parts || []).map((p) => p.name || p.id));
  const labelText = labels.map((l) => l.text + ' ' + l.label).join(' ');
  const labelsNear = labels.length >= 1 && labels.every((l) => l.top > l.canvasTop - 4);
  record(
    'circle on a box face uses R/Ø labels and Push/Pull keeps one part',
    /R/.test(labelText) && /Ø|diam/i.test(labelText) && labelsNear && partsBefore === 1 && partsAfter.length === 1 && cir._errors.length === 0,
    JSON.stringify({ labels, partsBefore, partsAfter, errors: cir._errors }),
  );
  await cir.context().close();

  const tools = await boot(browser);
  await drawRect(tools, '40,30');
  await clickWorld(tools, 20, 15, 0);
  await tools.keyboard.press('p');
  await tools.keyboard.type('12');
  await tools.keyboard.press('Enter');
  await tools.waitForTimeout(400);
  await tools.keyboard.press('Shift+Z');
  await tools.waitForTimeout(200);
  await tools.keyboard.press('f');
  await clickWorld(tools, 20, 15, 12);
  const offPt = await worldToScreen(tools, 28, 15, 12);
  await tools.mouse.move(offPt.x, offPt.y, { steps: 6 });
  await tools.waitForTimeout(140);
  const offsetHud = await tools.evaluate(() => [...document.querySelectorAll('#hud-dim-fields input')].map((el) => el.value + ' ' + (el.getAttribute('aria-label') || '')));
  await tools.keyboard.press('Escape');

  await tools.keyboard.press('m');
  await clickWorld(tools, 20, 15, 12);
  const movePt = await worldToScreen(tools, 28, 18, 12);
  await tools.mouse.move(movePt.x, movePt.y, { steps: 6 });
  await tools.waitForTimeout(140);
  const moveHud = await tools.evaluate(() => [...document.querySelectorAll('#hud-dim-fields input')].map((el) => el.value));
  const moveToast = await tools.evaluate(() => document.body.innerText.includes('nothing selected'));
  await tools.keyboard.press('Escape');

  await tools.keyboard.press('q');
  await clickWorld(tools, 20, 15, 12);
  await clickWorld(tools, 30, 15, 12);
  const rotPt = await worldToScreen(tools, 20, 24, 12);
  await tools.mouse.move(rotPt.x, rotPt.y, { steps: 6 });
  await tools.waitForTimeout(140);
  const rotHud = await tools.evaluate(() => [...document.querySelectorAll('#hud-dim-fields input')].map((el) => el.value));
  await tools.keyboard.press('Escape');

  await tools.keyboard.press('t');
  await clickWorld(tools, 0, 0, 0);
  const tapePt = await worldToScreen(tools, 40, 0, 0);
  await tools.mouse.move(tapePt.x, tapePt.y, { steps: 6 });
  await tools.waitForTimeout(140);
  const tapeHud = await tools.evaluate(() => {
    const inp = document.querySelector('#hud-dim-fields input');
    if (!inp) return { ok: false };
    const r = inp.getBoundingClientRect();
    return { ok: true, value: inp.value, bg: getComputedStyle(inp.parentElement).backgroundColor, w: r.width };
  });
  await tools.keyboard.press('Escape');

  await tools.keyboard.press('a');
  await clickWorld(tools, 0, 0, 0);
  await clickWorld(tools, 30, 0, 0);
  const arcPt = await worldToScreen(tools, 15, 10, 0);
  await tools.mouse.move(arcPt.x, arcPt.y, { steps: 4 });
  await tools.waitForTimeout(140);
  const arcUi = await tools.evaluate(() => {
    const panel = document.getElementById('hud-arc');
    const panelVisible = !!(panel && !panel.classList.contains('hidden') && getComputedStyle(panel).display !== 'none');
    const inputs = [...document.querySelectorAll('#hud-dim-fields input')].map((el) => ({
      value: el.value,
      bg: getComputedStyle(el.parentElement).backgroundColor,
    }));
    return { panelVisible, inputs };
  });

  record(
    'offset move rotate tape and arc stay error-free with live readouts',
    tools._errors.length === 0
      && offsetHud.some((t) => /\d/.test(t))
      && !moveToast
      && moveHud.length >= 1
      && rotHud.some((t) => /°/.test(t))
      && tapeHud.ok
      && !arcUi.panelVisible
      && arcUi.inputs.length >= 1,
    JSON.stringify({ errors: tools._errors, offsetHud, moveHud, moveToast, rotHud, tapeHud, arcUi }),
  );
  await tools.context().close();

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
