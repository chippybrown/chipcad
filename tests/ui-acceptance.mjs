/**
 * Real-UI acceptance runs for ChipCAD 0.1.43.
 * Uses Playwright mouse/keyboard only: no geometry APIs, no injected sketches.
 * Camera projection aims the pointer at world points a designer would see.
 * Inference is used by hovering until the snap engine locks, then clicking.
 */
import { chromium } from '/tmp/pw/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.CHIPCARD_URL || 'http://127.0.0.1:7843';
const ART = process.env.ARTIFACT_DIR || '/opt/cursor/artifacts';
const SAVE_DIR = process.env.SAVE_DIR || '/tmp/chipcad-accept';
const VERSION = '0.1.43';
const holes = [];
const shots = [];

fs.mkdirSync(ART, { recursive: true });
fs.mkdirSync(SAVE_DIR, { recursive: true });
fs.mkdirSync(path.join(ART, 'paver-run'), { recursive: true });
fs.mkdirSync(path.join(ART, 'cabinet-run'), { recursive: true });

function hole(msg) {
  holes.push(msg);
  console.log('HOLE:', msg);
}

async function shot(page, dir, name) {
  const file = path.join(ART, dir, name);
  await page.screenshot({ path: file, fullPage: false });
  shots.push(file);
  return file;
}

async function worldToScreen(page, x, y, z = 0) {
  return page.evaluate(([x, y, z]) => {
    const C = window.ChipCAD;
    const v = new C.THREE.Vector3(x, y, z).project(C.camera);
    const canvas = C.renderer.domElement;
    const r = canvas.getBoundingClientRect();
    return {
      x: r.left + (v.x * 0.5 + 0.5) * r.width,
      y: r.top + (-v.y * 0.5 + 0.5) * r.height,
      onCanvas: v.z > -1 && v.z < 1,
    };
  }, [x, y, z]);
}

async function canvasBox(page) {
  return page.evaluate(() => {
    const r = window.ChipCAD.renderer.domElement.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  });
}

async function sketchesFramed(page) {
  return page.evaluate(() => {
    const C = window.ChipCAD;
    const sketches = C.getDrawnSketches ? C.getDrawnSketches() : [];
    if (!sketches.length) return true;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const sk of sketches) {
      const uv = C.sampleSketchOutlineUV ? C.sampleSketchOutlineUV(sk) : [];
      for (const [u, v] of uv) {
        const w = C.uvToWorld(sk, u, v, 0);
        const p = w.clone().project(C.camera);
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      }
      if (Array.isArray(sk.worldPoints)) {
        for (const wp of sk.worldPoints) {
          const p = wp.clone ? wp.clone().project(C.camera) : new C.THREE.Vector3(wp.x, wp.y, wp.z).project(C.camera);
          minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
      }
    }
    return minX > -0.98 && maxX < 0.98 && minY > -0.98 && maxY < 0.98;
  });
}

async function fitView(page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press(' ');
  await page.waitForTimeout(80);
  await page.keyboard.press('Shift+Z');
  await page.waitForTimeout(700);
  if (!(await sketchesFramed(page))) {
    await page.click('#btn-fit');
    await page.waitForTimeout(700);
  }
}

async function hoverWorld(page, x, y, z = 0) {
  const p = await worldToScreen(page, x, y, z);
  const box = await canvasBox(page);
  if (p.x < box.left + 4 || p.x > box.right - 4 || p.y < box.top + 4 || p.y > box.bottom - 4) {
    hole(`Pointer target (${x.toFixed(1)}, ${y.toFixed(1)}) is off the canvas after fit`);
  }
  await page.mouse.move(p.x, p.y, { steps: 14 });
  await page.waitForTimeout(140);
  return p;
}

async function clickWorld(page, x, y, z = 0, opts = {}) {
  const p = await hoverWorld(page, x, y, z);
  await page.mouse.click(p.x, p.y, opts);
  await page.waitForTimeout(140);
  return p;
}

async function typeKeys(page, text) {
  await page.keyboard.type(text, { delay: 25 });
}

async function vcb(page, text) {
  await typeKeys(page, text);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(280);
}

async function state(page) {
  return page.evaluate(async () => {
    const r = await fetch('/api/state');
    return r.json();
  });
}

async function sketchCount(page) {
  const st = await state(page);
  return (st.sketches || []).length;
}

async function partCount(page) {
  const st = await state(page);
  return (st.parts || []).length;
}

async function historyLabels(page) {
  const st = await state(page);
  return (st.history || []).map((h) => h.label || h.tool);
}

async function newProject(page) {
  await page.keyboard.press('Escape');
  await page.click('#btn-file-menu');
  await page.click('[data-file-action="new"]');
  await page.waitForTimeout(300);
  const confirm = page.getByRole('button', { name: 'New Project', exact: true });
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(500);
}

function inspectSaved(file, expectTools) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const hist = raw.history || [];
  if (hist.length < expectTools.length) {
    hole(`${path.basename(file)} history has ${hist.length} steps, expected at least ${expectTools.length}`);
  }
  for (const tool of expectTools) {
    if (!hist.some((h) => h.tool === tool || String(h.label || '').toLowerCase().includes(tool.replace('_', '/')))) {
      hole(`${path.basename(file)} history is missing a ${tool} step`);
    }
  }
  const unlabeled = hist.filter((h) => !h.label || !h.tool);
  if (unlabeled.length) hole(`${path.basename(file)} has history steps without a tool or label`);
  const withSnap = hist.filter((h) => h.params && (h.params.snapLabel || (h.params.snap && h.params.snap.label) || String(h.label).includes('·')));
  if (withSnap.length < 1) hole(`${path.basename(file)} history never recorded an inference or snap`);
  return { history: hist.map((h) => ({ tool: h.tool, label: h.label, snap: h.params && (h.params.snapLabel || (h.params.snap && h.params.snap.label)) })) };
}

async function saveAsChipcad(page, filename) {
  const destName = filename.replace(/\.chipcad\.json$/, '.chipcad');
  for (const old of [
    path.join(SAVE_DIR, destName),
    path.join(SAVE_DIR, destName + '.json'),
    path.join(SAVE_DIR, destName.replace(/\.chipcad$/, '.chipcad.json')),
  ]) {
    if (fs.existsSync(old)) fs.unlinkSync(old);
  }
  await page.keyboard.press('Control+Shift+S');
  await page.waitForTimeout(400);
  const folder = page.locator('#cc-save-folder');
  const name = page.locator('#cc-save-name');
  if (await folder.count()) {
    await folder.fill(SAVE_DIR);
    await name.fill(destName);
    await page.click('.cc-saveas-modal [data-act="ok"], .cc-save-modal [data-act="ok"]');
    await page.waitForTimeout(800);
  } else {
    hole(`Save As dialog did not appear for ${filename}`);
  }
  const candidates = [
    path.join(SAVE_DIR, destName),
    path.join(SAVE_DIR, destName + '.json'),
    path.join(SAVE_DIR, destName.replace(/\.chipcad$/, '.chipcad.json')),
  ];
  const src = candidates.find((p) => fs.existsSync(p));
  if (!src) {
    hole(`Saved file missing for ${filename}`);
    return null;
  }
  const dest = path.join(ART, destName);
  fs.copyFileSync(src, dest);
  fs.mkdirSync('/agent/repos/chipcad/web/samples', { recursive: true });
  fs.copyFileSync(src, path.join('/agent/repos/chipcad/web/samples', destName));
  return dest;
}

async function runPaver(page) {
  console.log('=== Paver grid ===');
  await page.keyboard.press('r');
  await page.waitForTimeout(150);
  await clickWorld(page, 0, 0, 0); // inference: Origin
  await hoverWorld(page, 80, 80, 0);
  await vcb(page, '24",24"');
  await fitView(page);
  await shot(page, 'paver-run', '01-rectangle.png');
  let n = await sketchCount(page);
  if (n < 1) hole('Paver: typed 24",24" rectangle did not create a sketch face');

  await page.keyboard.press(' ');
  await clickWorld(page, 304.8, 304.8, 0); // face center
  await page.keyboard.press('m');
  await page.keyboard.down('Control');
  await clickWorld(page, 0, 0, 0, { modifiers: ['Control'] }); // Origin
  await page.keyboard.up('Control');
  await hoverWorld(page, 220, 2, 0); // infer On Red Axis
  await vcb(page, '24"');
  await shot(page, 'paver-run', '02-copy-red.png');
  n = await sketchCount(page);
  if (n < 2) hole('Paver: Move+Ctrl copy along red 24" did not create a second paver');

  await vcb(page, 'x5');
  await fitView(page);
  await shot(page, 'paver-run', '03-array-row.png');
  n = await sketchCount(page);
  if (n < 6) hole(`Paver: x5 array produced ${n} sketches, expected 6`);

  await page.keyboard.press('Escape');
  await page.keyboard.press(' ');
  const rowCorners = [];
  for (const x of [-30, 6 * 609.6 + 30]) {
    for (const y of [-30, 609.6 + 30]) rowCorners.push(await worldToScreen(page, x, y, 0));
  }
  const canvas = await canvasBox(page);
  const x0 = Math.max(canvas.left + 10, Math.min(...rowCorners.map((p) => p.x)) - 18);
  const y0 = Math.max(canvas.top + 10, Math.min(...rowCorners.map((p) => p.y)) - 18);
  const x1 = Math.min(canvas.right - 10, Math.max(...rowCorners.map((p) => p.x)) + 18);
  const y1 = Math.min(canvas.bottom - 10, Math.max(...rowCorners.map((p) => p.y)) + 18);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 18 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const selected = await page.evaluate(() => (window.ChipCADSketchSelect && window.ChipCADSketchSelect.getSelection ? window.ChipCADSketchSelect.getSelection().length : 0));
  if (selected < 6) hole(`Paver: window select picked ${selected} sketches, expected 6`);
  await shot(page, 'paver-run', '04-box-select-row.png');

  await page.keyboard.press('m');
  await page.keyboard.down('Control');
  await clickWorld(page, 0, 0, 0, { modifiers: ['Control'] });
  await page.keyboard.up('Control');
  await hoverWorld(page, 2, 220, 0); // infer On Green Axis
  await vcb(page, '24"');
  await vcb(page, 'x5');
  await fitView(page);
  await shot(page, 'paver-run', '05-grid.png');
  n = await sketchCount(page);
  if (n < 36) hole(`Paver: 6x6 grid produced ${n} sketches, expected 36`);

  await page.keyboard.press('Control+z');
  await page.waitForTimeout(450);
  const afterUndo = await sketchCount(page);
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(450);
  const afterRedo = await sketchCount(page);
  if (!(afterUndo < afterRedo)) hole(`Paver: Ctrl+Z/Ctrl+Y did not step history (${afterUndo} then ${afterRedo})`);

  await page.keyboard.press(' ');
  await clickWorld(page, 304.8, 304.8, 0);
  await page.keyboard.press('p');
  await page.waitForTimeout(200);
  await vcb(page, '2"');
  await fitView(page);
  await shot(page, 'paver-run', '06-push-pull.png');
  const parts = await partCount(page);
  if (parts < 1) hole('Paver: Push/Pull 2" did not create a solid');

  await page.keyboard.press('d');
  await clickWorld(page, 0, 0, 0);
  await clickWorld(page, 6 * 609.6, 0, 0);
  await hoverWorld(page, 6 * 304.8, -80, 0);
  await page.mouse.click(...Object.values(await worldToScreen(page, 6 * 304.8, -80, 0)).slice(0, 2));
  await shot(page, 'paver-run', '07-dimension.png');

  const labels = await historyLabels(page);
  console.log('Paver history:', labels);
  const saved = await saveAsChipcad(page, `pavers-v1-${VERSION}.chipcad`);
  if (saved) inspectSaved(saved, ['rect', 'copy', 'push_pull']);
  return saved;
}

async function runCabinet(page) {
  console.log('=== Cabinet base plan ===');
  await newProject(page);
  await shot(page, 'cabinet-run', '01-empty.png');

  await page.keyboard.press('Escape');
  await page.keyboard.press('r');
  await clickWorld(page, 0, 0, 0); // Origin
  await hoverWorld(page, 100, 80, 0);
  await vcb(page, '36",24"');
  await fitView(page);
  await shot(page, 'cabinet-run', '02-rectangle.png');
  if ((await sketchCount(page)) < 1) hole('Cabinet: 36" x 24" rectangle did not create a face');

  // Tape guides pulled from cabinet edges, 3/4" inset, inferenced on the edge.
  await page.keyboard.press('t');
  await clickWorld(page, 300, 0, 0); // On Edge, away from midpoint/endpoints
  await hoverWorld(page, 300, 40, 0);
  await vcb(page, '0.75"');
  await page.keyboard.press('t');
  await clickWorld(page, 0, 180, 0);
  await hoverWorld(page, 40, 180, 0);
  await vcb(page, '0.75"');
  await fitView(page);
  await shot(page, 'cabinet-run', '03-tape-guides.png');

  // Offset inward 3/4" for the cabinet wall.
  await page.keyboard.press('Escape');
  await page.keyboard.press('f');
  await clickWorld(page, 457.2, 304.8, 0);
  await hoverWorld(page, 457.2, 260, 0); // move inward so typed distance stays inward
  await vcb(page, '0.75"');
  await shot(page, 'cabinet-run', '04-offset.png');
  if ((await sketchCount(page)) < 2) hole('Cabinet: Offset 3/4" did not create an inner loop');

  // Draw an overshooting line from the left edge, then Trim it back to the cabinet edge.
  await page.keyboard.press('Escape');
  await page.keyboard.press('l');
  await clickWorld(page, 0, 304.8, 0); // On Edge / midpoint inference
  await hoverWorld(page, 700, 304.8, 0); // On Red Axis
  await clickWorld(page, 1100, 304.8, 0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await fitView(page);
  await shot(page, 'cabinet-run', '05-overshoot-line.png');

  const trimBtn = page.locator('#cad-left-dock [data-tool="trim"]');
  if (await trimBtn.count()) await trimBtn.click();
  else hole('Cabinet: Trim tool button missing');
  await clickWorld(page, 1020, 304.8, 0);
  await shot(page, 'cabinet-run', '06-trim.png');

  await page.keyboard.press('Escape');
  await page.keyboard.press('l');
  await clickWorld(page, 457.2, 0, 0); // midpoint of the front edge
  await hoverWorld(page, 457.2, 120, 0); // infer On Green Axis
  await clickWorld(page, 457.2, 220, 0); // stop short of the back edge
  await page.keyboard.press('Escape');
  const extBtn = page.locator('#cad-left-dock [data-tool="extend"]');
  if (await extBtn.count()) await extBtn.click();
  else hole('Cabinet: Extend tool button missing');
  await clickWorld(page, 457.2, 200, 0); // click the free end to extend to the back edge
  await shot(page, 'cabinet-run', '07-extend.png');
  const afterExtend = await historyLabels(page);
  if (!afterExtend.some((l) => /extend/i.test(l))) hole('Cabinet: Extend did not lengthen the short line to the back edge');

  await page.keyboard.press('Escape');
  await page.keyboard.press(' ');
  await clickWorld(page, 457.2, 304.8, 0);
  await page.keyboard.press('p');
  await page.waitForTimeout(200);
  await vcb(page, '4"');
  await fitView(page);
  await shot(page, 'cabinet-run', '08-push-pull.png');
  if ((await partCount(page)) < 1) hole('Cabinet: Push/Pull did not create a solid');

  await page.keyboard.press('d');
  await clickWorld(page, 0, 0, 0);
  await clickWorld(page, 914.4, 0, 0);
  const dimOff = await worldToScreen(page, 457.2, -70, 0);
  await page.mouse.move(dimOff.x, dimOff.y);
  await page.mouse.click(dimOff.x, dimOff.y);
  await shot(page, 'cabinet-run', '09-dimension.png');

  const labels = await historyLabels(page);
  console.log('Cabinet history:', labels);
  const saved = await saveAsChipcad(page, `cabinet-base-plan-v1-${VERSION}.chipcad`);
  if (saved) inspectSaved(saved, ['rect', 'tape', 'offset', 'trim', 'extend', 'push_pull']);
  return saved;
}

async function main() {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-gl=angle', '--ignore-gpu-blocklist'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: path.join(ART, 'videos'), size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewport canvas', { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.click('#viewport canvas, #viewport');
  await newProject(page);
  await shot(page, 'paver-run', '00-start.png');

  let paverFile = null;
  let cabinetFile = null;
  try {
    paverFile = await runPaver(page);
  } catch (err) {
    hole('Paver run threw: ' + err.message);
    await shot(page, 'paver-run', '99-error.png');
  }
  try {
    cabinetFile = await runCabinet(page);
  } catch (err) {
    hole('Cabinet run threw: ' + err.message);
    await shot(page, 'cabinet-run', '99-error.png');
  }

  const video = page.video();
  await context.close();
  await browser.close();
  let videoPath = null;
  if (video) {
    videoPath = await video.path();
    const dest = path.join(ART, 'acceptance-ui-run.webm');
    fs.copyFileSync(videoPath, dest);
    videoPath = dest;
  }

  const report = { holes, shots, paverFile, cabinetFile, videoPath };
  fs.writeFileSync(path.join(ART, 'acceptance-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (holes.length) process.exitCode = 2;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
