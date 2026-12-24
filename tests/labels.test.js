'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Labels = require('../web/labels.js');

const SAMPLE_CUTLIST = [
  { id: 'side-l', name: 'Left Side', material: 'plywood', w: 19.05, d: 304.8, h: 762 },
  { id: 'side-r', name: 'Right Side', material: 'plywood', w: 19.05, d: 304.8, h: 762 },
  { id: 'shelf', name: 'Shelf (edge band front)', material: 'oak', w: 723.9, d: 292.1, h: 19.05 },
  { id: 'rail', name: 'Top Rail', material: 'maple', w: 762, d: 50.8, h: 19.05 },
];

function sampleInput(extra) {
  return Object.assign({
    cutList: SAMPLE_CUTLIST,
    projectName: 'Shop Cabinet',
    units: 'in',
    includeQr: true,
    extrasById: {
      'side-l': { grain: 'z', edgeBanding: { front: true, top: true } },
      'side-r': { grain: 'z', edgeBanding: 'Front, Top' },
      shelf: { grain: 'x' },
      rail: { grain: 'cross', edgeBanding: ['L1'] },
    },
  }, extra || {});
}

describe('part labels from cut list and balloons', () => {
  it('makes one label per part instance with matching balloon numbers', () => {
    const labels = Labels.buildLabels(sampleInput({ includeQr: false }));
    assert.equal(labels.length, SAMPLE_CUTLIST.length);
    assert.deepEqual(labels.map(l => l.balloon), ['1', '2', '3', '4']);
    assert.deepEqual(labels.map(l => l.id), SAMPLE_CUTLIST.map(p => p.id));
    const fromList = Labels.balloonIdsFromCutList(SAMPLE_CUTLIST);
    assert.equal(fromList.get('shelf'), '3');
  });

  it('uses packet cut-list numbers when twins share a balloon', () => {
    const numOf = new Map([['side-l', 1], ['side-r', 1], ['shelf', 2], ['rail', 3]]);
    const packet = { pages: [{ numOf }], P: { balloons: [] } };
    const labels = Labels.buildLabels(sampleInput({ packet, includeQr: false }));
    assert.equal(labels.length, 4);
    assert.deepEqual(labels.map(l => l.balloon), ['1', '1', '2', '3']);
  });

  it('formats L x W x T with inch fractions and millimetres', () => {
    const inch = Labels.buildLabels(sampleInput({ units: 'in', includeQr: false }));
    assert.equal(inch[0].lwtText, '30" x 12" x 3/4"');
    assert.equal(inch[2].lwtText, '28-1/2" x 11-1/2" x 3/4"');
    const mm = Labels.buildLabels(sampleInput({ units: 'mm', includeQr: false }));
    assert.equal(mm[0].lwtText, '762 mm x 304.8 mm x 19.1 mm');
    assert.equal(Labels.formatInchFraction(19.05, 32), '3/4"');
    assert.equal(Labels.formatInchFraction(25.4, 32), '1"');
  });

  it('shows material, edge banding, grain, and project name', () => {
    const labels = Labels.buildLabels(sampleInput({ includeQr: false }));
    assert.equal(labels[0].material, 'Birch Ply');
    const fromColor = Labels.buildLabels({
      cutList: [{ id: 'side-l', name: 'Left Side', material: '', color: '#DFC79C', w: 19.05, d: 304.8, h: 762 }],
      units: 'in',
    });
    assert.equal(fromColor[0].material, 'Birch Ply');
    assert.equal(labels[0].edgeBanding, 'Front, Top');
    assert.equal(labels[2].edgeBanding, 'Front');
    assert.equal(labels[3].edgeBanding, 'L1');
    assert.equal(labels[0].projectName, 'Shop Cabinet');
    assert.equal(labels[0].grainKind, 'length');
    assert.equal(labels[2].grainKind, 'length');
    const cross = Labels.grainArrowKind('cross', 762, 50.8, 19.05);
    assert.equal(cross.kind, 'width');
    const thick = Labels.grainArrowKind('y', 762, 19.05, 50.8);
    assert.equal(thick.kind, 'thickness');
  });

  it('prints only selected parts', () => {
    const labels = Labels.buildLabels(sampleInput({
      includeQr: false,
      onlySelected: true,
      selectedIds: ['shelf', 'rail'],
    }));
    assert.equal(labels.length, 2);
    assert.deepEqual(labels.map(l => l.id), ['shelf', 'rail']);
    assert.deepEqual(labels.map(l => l.balloon), ['3', '4']);
    const leaked = Labels.buildLabels(sampleInput({
      includeQr: false,
      onlySelected: true,
      selectedIds: [],
      selectedId: 'shelf',
    }));
    assert.equal(leaked.length, 0);
  });

  it('includes a QR payload of the part ID only when requested', () => {
    const withQr = Labels.buildLabels(sampleInput({ includeQr: true }));
    const noQr = Labels.buildLabels(sampleInput({ includeQr: false }));
    assert.equal(withQr[0].qrPayload, 'side-l');
    assert.equal(noQr[0].qrPayload, '');
    const qr = Labels.encodeQr('side-l');
    assert.ok(qr.size >= 21);
    assert.equal(qr.modules.length, qr.size);
    assert.equal(Labels.qrIsDark(qr, 0, 0), true);
    assert.equal(Labels.qrIsDark(qr, 1, 1), false);
    assert.equal(Labels.qrIsDark(qr, 3, 3), true);
    const rows = qr.modules.map(r => r.map(c => c ? '#' : '.').join(''));
    assert.deepEqual(rows, [
      '#######.##....#######',
      '#.....#.#####.#.....#',
      '#.###.#.#.#...#.###.#',
      '#.###.#...##..#.###.#',
      '#.###.#.###.#.#.###.#',
      '#.....#....##.#.....#',
      '#######.#.#.#.#######',
      '..........###........',
      '#..#######..##..#.###',
      '##..#...#.#.#.#.#....',
      '#.###.#..#...##.#.###',
      '.#..#..##..#......###',
      '...#..#.###...#..#.##',
      '........#.###....##..',
      '#######.#.#.#####.#..',
      '#.....#.#..###..###..',
      '#.###.#.#####.#.##.##',
      '#.###.#.#####.....#..',
      '#.###.#..#....#.#.###',
      '#.....#......###..###',
      '#######.#..#.........',
    ]);
  });

  it('writes an Avery 5160 30-up Letter PDF and single-label printer PDFs', () => {
    const labels = Labels.buildLabels(sampleInput({ includeQr: true }));
    const avery = Labels.renderPdf(labels, 'avery5160');
    const averyText = Buffer.from(avery).toString('latin1');
    assert.equal(averyText.startsWith('%PDF-1.4'), true);
    assert.equal(Labels.pdfPageCount(avery), 1);
    const box = Labels.pdfMediaBoxes(avery)[0];
    assert.ok(Math.abs(box.wPt - 8.5 * 72) < 0.05);
    assert.ok(Math.abs(box.hPt - 11 * 72) < 0.05);
    assert.match(averyText, /Left Side/);
    assert.match(averyText, /Shop Cabinet/);
    assert.match(averyText, /30" x 12" x 3\/4"/);
    assert.match(averyText, /Birch Ply/);
    assert.match(averyText, /Edges: Front, Top/);

    const many = [];
    for (let i = 0; i < 31; i++) {
      many.push(Object.assign({}, labels[0], { id: 'p' + i, balloon: String(i + 1), name: 'Part ' + (i + 1) }));
    }
    const twoPages = Labels.renderPdf(many, 'avery5160');
    assert.equal(Labels.pdfPageCount(twoPages), 2);

    const four = Labels.renderPdf(labels.slice(0, 2), '4x6');
    assert.equal(Labels.pdfPageCount(four), 2);
    const box4 = Labels.pdfMediaBoxes(four)[0];
    assert.ok(Math.abs(box4.wPt - 6 * 72) < 0.05);
    assert.ok(Math.abs(box4.hPt - 4 * 72) < 0.05);

    const two = Labels.renderPdf(labels.slice(0, 1), '2x4');
    const box2 = Labels.pdfMediaBoxes(two)[0];
    assert.ok(Math.abs(box2.wPt - 4 * 72) < 0.05);
    assert.ok(Math.abs(box2.hPt - 2 * 72) < 0.05);
  });

  it('renders an SVG preview and never uses Assembly wording', () => {
    const labels = Labels.buildLabels(sampleInput({ includeQr: true }));
    const pages = Labels.renderSvgPages(labels, 'avery5160');
    assert.equal(pages.length, 1);
    assert.match(pages[0], /<svg /);
    assert.match(pages[0], /Left Side/);
    const blob = pages.join('\n') + Buffer.from(Labels.renderPdf(labels, '4x6')).toString('latin1');
    assert.equal(/assembly/i.test(blob), false);
    assert.equal(/sub-assembly/i.test(blob), false);
    assert.match(blob, /Part /);
  });
});
