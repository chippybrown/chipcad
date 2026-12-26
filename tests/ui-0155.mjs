/**
 * 0.1.55: Push/Pull readout cleanup, circle guides, and Rotate on flat sketches.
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
  await page.waitForTimeout(220);
}

async function main() {
  const browser = await chromium.launch({ headless: true });

  const pp = await boot(browser);
  await drawRect(pp, '40,30');
  await clickWorld(pp, 20, 15, 0);
  await pp.keyboard.press('p');
  await pp.keyboard.type('16');
  await pp.keyboard.press('Enter');
  await pp.waitForTimeout(450);
  await pp.keyboard.press('Shift+Z');
  await pp.waitForTimeout(200);
  const topZ = await pp.evaluate(() => window.ChipCAD.getState()?.parts?.[0]?.bbox_max?.[2] || 16);
  await pp.keyboard.press('p');
  const face = await worldToScreen(pp, 20, 15, topZ);
  await pp.mouse.move(face.x, face.y);
  await pp.mouse.down();
  await pp.mouse.move(face.x, face.y - 60, { steps: 8 });
  await pp.waitForTimeout(160);
  const during = await pp.evaluate(() => {
    const badge = [...document.body.querySelectorAll('div')].find((el) => /^[+-]\d/.test((el.textContent || '').trim()) && /mm|in/.test(el.textContent || '') && getComputedStyle(el).display !== 'none' && el.style.position === 'fixed');
    const hud = [...document.querySelectorAll('#hud-dim-fields input')].filter((el) => el.offsetParent !== null);
    return { badge: badge ? badge.textContent : null, hud: hud.map((el) => el.value) };
  });
  await pp.mouse.up();
  await pp.waitForTimeout(400);
  const afterDrag = await pp.evaluate(() => {
    const hud = document.getElementById('hud-dim-fields');
    const visible = !!(hud && !hud.classList.contains('hidden') && [...hud.querySelectorAll('input')].some((el) => el.offsetParent !== null));
    return { visible, text: hud ? hud.textContent : '' };
  });

  await pp.keyboard.press('p');
  const side = await worldToScreen(pp, 20, 0, 8);
  await pp.mouse.click(side.x, side.y);
  await pp.waitForTimeout(120);
  await pp.mouse.move(side.x, side.y - 36, { steps: 8 });
  await pp.waitForTimeout(120);
  await pp.mouse.click(side.x, side.y - 36);
  await pp.waitForTimeout(250);
  await pp.mouse.move(side.x + 90, side.y + 70, { steps: 4 });
  await pp.waitForTimeout(200);
  const afterClick = await pp.evaluate(() => {
    const menus = [...document.querySelectorAll('.ctx-menu, .cc-ctx-menu, .cc71-menu, .face-caddy, .edge-caddy, .vertex-caddy, .selection-helper, [role="menu"]')]
      .filter((el) => {
        if (el.closest('#file-dropdown, .dropdown-menu, .sidebar, .inspector, .file-menu')) return false;
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return st.display !== 'none' && st.visibility !== 'hidden' && !el.classList.contains('hidden') && r.width > 8 && r.height > 8;
      })
      .map((el) => ({ cls: el.className, text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) }));
    const hud = document.getElementById('hud-dim-fields');
    const visible = !!(hud && !hud.classList.contains('hidden') && [...hud.querySelectorAll('input')].some((el) => el.offsetParent !== null));
    return { menus, visible };
  });
  record(
    'push pull keeps one readout, hides it after commit, and leaves no context menu',
    !during.badge && during.hud.length === 1 && !afterDrag.visible && afterClick.menus.length === 0 && !afterClick.visible && pp._errors.length === 0,
    JSON.stringify({ during, afterDrag, afterClick, errors: pp._errors }),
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
  await cir.waitForTimeout(200);
  await cir.keyboard.press('c');
  const center = await worldToScreen(cir, 20, 0, 8);
  await cir.mouse.click(center.x, center.y);
  await cir.waitForTimeout(100);
  await cir.mouse.move(center.x + 36, center.y, { steps: 6 });
  await cir.waitForTimeout(120);
  await cir.mouse.click(center.x + 36, center.y);
  await cir.waitForTimeout(300);
  const leftover = await cir.evaluate(() => {
    const names = [];
    window.ChipCAD.scene.traverse((obj) => {
      if (obj.name === 'circle-radius-guide') names.push(obj.name);
    });
    const live = window.ChipCAD.scene.getObjectByName('live-draw-dims');
    const circle = window.ChipCAD.getDrawnSketches().find((s) => s.kind === 'circle');
    return { guides: names.length, live: live ? live.children.length : 0, closed: !!(circle && circle.closed) };
  });
  record(
    'committed circle leaves no center bracket or guide line',
    leftover.guides === 0 && leftover.live === 0 && leftover.closed && cir._errors.length === 0,
    JSON.stringify({ leftover, errors: cir._errors }),
  );
  await cir.context().close();

  const rot = await boot(browser);
  await drawRect(rot, '40,30');
  await rot.keyboard.press('q');
  await clickWorld(rot, 20, 15, 0);
  await clickWorld(rot, 40, 15, 0);
  const spin = await worldToScreen(rot, 20, 30, 0);
  await rot.mouse.move(spin.x, spin.y, { steps: 6 });
  await rot.waitForTimeout(160);
  const liveRot = await rot.evaluate(() => {
    const hud = [...document.querySelectorAll('#hud-dim-fields input')].map((el) => el.value);
    const toast = document.querySelector('.toast, #toast');
    const toastText = toast && !toast.classList.contains('hidden') ? toast.textContent : '';
    return { hud, toastText, body: document.body.innerText.includes('Click a pivot point on a part') };
  });
  await rot.mouse.click(spin.x, spin.y);
  await rot.waitForTimeout(300);
  const rotated = await rot.evaluate(() => {
    const sk = window.ChipCAD.getDrawnSketches().find((s) => s.closed);
    if (!sk) return null;
    const uv = window.ChipCAD.sampleSketchOutlineUV(sk) || [];
    const pts = uv.map(([u, v]) => window.ChipCAD.uvToWorld(sk, u, v, 0));
    return pts.map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);
  });
  const moved = Array.isArray(rotated) && rotated.some((p) => Math.abs(p[0]) > 1 || Math.abs(p[1] - 30) > 1);
  record(
    'rotate works on a flat rectangle and shows a live angle',
    liveRot.hud.some((t) => /°/.test(t)) && !liveRot.body && moved && rot._errors.length === 0,
    JSON.stringify({ liveRot, rotated, moved, errors: rot._errors }),
  );
  await rot.context().close();

  const toast = await boot(browser);
  await toast.keyboard.press('q');
  const canvasBox = await toast.locator('#viewport canvas').boundingBox();
  await toast.mouse.click(canvasBox.x + 36, canvasBox.y + 36);
  await toast.waitForTimeout(160);
  const before = await toast.evaluate(() => {
    const el = document.querySelector('#toast, .toast');
    return !!(el && !el.classList.contains('hidden') && el.textContent.trim());
  });
  await toast.keyboard.press('r');
  await toast.waitForTimeout(80);
  const after = await toast.evaluate(() => {
    const el = document.querySelector('#toast, .toast');
    return !!(el && !el.classList.contains('hidden') && el.textContent.trim());
  });
  record(
    'switching tools clears the active toast',
    before && !after && toast._errors.length === 0,
    JSON.stringify({ before, after, errors: toast._errors }),
  );
  await toast.context().close();

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  await browser.close();
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
