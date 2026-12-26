/**
 * 0.1.53: eraser targeting, single Push/Pull input, live circle sizing,
 * and toolbar readouts.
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
  await page.waitForTimeout(160);
}

async function handleCount(page) {
  return page.evaluate(() => {
    const g = window.ChipCAD.scene.getObjectByName('sketch-select-handles');
    return g ? g.children.length : 0;
  });
}

async function dots(page) {
  return page.evaluate(() => window.ChipCAD.acquiredDots());
}

async function main() {
  const browser = await chromium.launch({ headless: true });

  const erase = await boot(browser);
  await drawRect(erase, '40,30');
  await drawCross(erase);
  await erase.keyboard.press(' ');
  await clickWorld(erase, 20, 15, 0);
  await erase.keyboard.press('e');
  await clickWorld(erase, 20, 15, 0);
  await erase.waitForTimeout(250);
  const afterErase = await erase.evaluate(() => window.ChipCAD.getDrawnSketches().map((s) => ({ kind: s.kind, closed: !!s.closed })));
  const handles1 = await handleCount(erase);
  const dots1 = await dots(erase);
  const facesBefore = afterErase.filter((s) => s.closed).length;
  await clickWorld(erase, 20, 15, 0);
  await erase.waitForTimeout(200);
  const facesAfter = await erase.evaluate(() => window.ChipCAD.getDrawnSketches().filter((s) => s.closed).length);
  const crossGone = afterErase.every((s) => s.kind !== 'polyline');
  record(
    'eraser deletes the cross line and leaves the rectangle',
    crossGone && facesBefore >= 1 && facesAfter === facesBefore && handles1 === 0 && dots1 === 0,
    JSON.stringify({ afterErase, handles1, dots1, facesBefore, facesAfter }),
  );
  await erase.context().close();

  const undo = await boot(browser);
  await drawRect(undo, '40,30');
  await drawCross(undo);
  await undo.keyboard.press(' ');
  await clickWorld(undo, 20, 15, 0);
  await undo.keyboard.press('Control+z');
  await undo.waitForTimeout(350);
  const handles2 = await handleCount(undo);
  const dots2 = await dots(undo);
  record('undo clears sketch handles and inference dots', handles2 === 0 && dots2 === 0, JSON.stringify({ handles2, dots2 }));
  await undo.context().close();

  const edge = await boot(browser);
  await drawRect(edge, '40,30');
  await edge.keyboard.press(' ');
  await clickWorld(edge, 20, 0, 0);
  await edge.waitForTimeout(120);
  const beforeDel = await edge.evaluate(() => window.ChipCAD.getDrawnSketches().length);
  await edge.keyboard.press('Delete');
  await edge.waitForTimeout(250);
  const afterDel = await edge.evaluate(() => window.ChipCAD.getDrawnSketches().map((s) => ({ kind: s.kind, closed: !!s.closed, n: (s.worldPoints || []).length })));
  await edge.keyboard.press('Control+z');
  await edge.waitForTimeout(350);
  const restored = await edge.evaluate(() => window.ChipCAD.getDrawnSketches().some((s) => s.kind === 'rect' && s.closed));
  const handles3 = await handleCount(edge);
  record(
    'delete removes one sketch edge and undo restores it',
    beforeDel === 1 && afterDel.length >= 1 && afterDel.every((s) => !s.closed) && restored && handles3 === 0,
    JSON.stringify({ beforeDel, afterDel, restored, handles3 }),
  );
  await edge.context().close();

  const pp = await boot(browser);
  await drawRect(pp, '40,30');
  await clickWorld(pp, 20, 15, 0);
  await pp.keyboard.press('p');
  await pp.keyboard.type('12');
  await pp.keyboard.press('Enter');
  await pp.waitForTimeout(400);
  await pp.keyboard.press('Shift+Z');
  await pp.waitForTimeout(200);
  await pp.keyboard.press('p');
  await clickWorld(pp, 20, 15, 12);
  await pp.waitForTimeout(150);
  const ppUi = await pp.evaluate(() => {
    const pill = document.getElementById('pp-dist-pill');
    const pillVisible = !!(pill && !pill.classList.contains('hidden'));
    const inputs = [...document.querySelectorAll('#hud-dim-fields input')].filter((el) => el.offsetParent !== null);
    return { pillVisible, inputs: inputs.length, value: inputs[0] ? inputs[0].value : null };
  });
  record('push pull shows exactly one distance input', !ppUi.pillVisible && ppUi.inputs === 1, JSON.stringify(ppUi));
  await pp.context().close();

  const cir = await boot(browser);
  await drawRect(cir, '40,30');
  await clickWorld(cir, 20, 15, 0);
  await cir.keyboard.press('p');
  await cir.keyboard.type('16');
  await cir.keyboard.press('Enter');
  await cir.waitForTimeout(400);
  await cir.keyboard.press('Shift+Z');
  await cir.waitForTimeout(250);
  await cir.keyboard.press('c');
  const center = await worldToScreen(cir, 20, 0, 8);
  await cir.mouse.click(center.x, center.y);
  await cir.waitForTimeout(120);
  const r0 = await cir.evaluate(() => window.ChipCAD.getActiveTool && null);
  void r0;
  await cir.mouse.move(center.x + 40, center.y, { steps: 6 });
  await cir.waitForTimeout(120);
  const live = await cir.evaluate(() => {
    const text = [...document.querySelectorAll('#hud-dim-fields input')].map((el) => el.getAttribute('aria-label') || '').join(' ');
    const inputs = [...document.querySelectorAll('#hud-dim-fields input')].filter((el) => el.offsetParent !== null);
    const boxes = inputs.map((el) => el.getBoundingClientRect());
    const overlap = boxes.length >= 2 && !(boxes[0].right < boxes[1].left || boxes[1].right < boxes[0].left || boxes[0].bottom < boxes[1].top || boxes[1].bottom < boxes[0].top);
    return { text, inputs: inputs.length, overlap, radius: window.ChipCAD.getDrawnSketches };
  });
  const radiusNow = await cir.evaluate(() => {
    const preview = window.ChipCAD.getToolPreviewChildren ? window.ChipCAD.getToolPreviewChildren() : [];
    return preview.length;
  });
  await cir.mouse.click(center.x + 40, center.y);
  await cir.waitForTimeout(300);
  const committed = await cir.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().find((s) => s.kind === 'circle');
    const hud = document.getElementById('hud-dim-fields');
    const visible = hud && !hud.classList.contains('hidden') && [...hud.querySelectorAll('input')].some((el) => el.offsetParent !== null);
    return { closed: !!(sk && sk.closed), visible: !!visible };
  });
  record(
    'circle on a face resizes live and commits closed',
    live.inputs >= 1 && !live.overlap && /R/.test(live.text) && committed.closed && !committed.visible && radiusNow > 0,
    JSON.stringify({ live, committed, radiusNow }),
  );
  await cir.context().close();

  const tools = await boot(browser);
  await tools.keyboard.press('a');
  await clickWorld(tools, 0, 0, 0);
  await clickWorld(tools, 30, 0, 0);
  const arcPt = await worldToScreen(tools, 15, 10, 0);
  await tools.mouse.move(arcPt.x, arcPt.y, { steps: 4 });
  await tools.waitForTimeout(120);
  const arcText = await tools.evaluate(() => [...document.querySelectorAll('#hud-dim-fields input')].map((el) => el.getAttribute('aria-label') || '').join(' '));
  await tools.keyboard.press('Escape');

  await drawRect(tools, '40,30');
  const bubble = async (key, x, y) => {
    await tools.keyboard.press(key);
    await clickWorld(tools, x, y, 0);
    const p = await worldToScreen(tools, x + 8, y + 6, 0);
    await tools.mouse.move(p.x, p.y, { steps: 4 });
    await tools.waitForTimeout(80);
    return tools.evaluate(() => {
      const el = document.getElementById('drag-readout');
      return !!(el && !el.classList.contains('hidden'));
    });
  };
  const offsetBubble = await bubble('f', 20, 15);
  await tools.keyboard.press('Escape');
  const moveBubble = await bubble('m', 20, 15);
  await tools.keyboard.press('Escape');
  const rotateBubble = await bubble('q', 20, 15);
  await tools.keyboard.press('Escape');
  const tapeBubble = await bubble('t', 0, 0);
  await tools.keyboard.press('b');
  await tools.waitForTimeout(120);
  const paintOpen = await tools.evaluate(() => {
    const hud = document.getElementById('hud-paint');
    return !!(hud && !hud.classList.contains('hidden'));
  });
  record(
    'toolbar readouts stay on dimension lines and paint opens',
    /Chord|R/.test(arcText) && !offsetBubble && !moveBubble && !rotateBubble && !tapeBubble && paintOpen,
    JSON.stringify({ arcText, offsetBubble, moveBubble, rotateBubble, tapeBubble, paintOpen }),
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
