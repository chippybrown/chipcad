'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  extractCargoVersion,
  extractHtmlVersions,
  compareVersions,
} = require('../scripts/check-versions.js');

const ROOT = path.resolve(__dirname, '..');

function htmlWith(brandVersion, labelVersion) {
  return [
    '<header class="toolbar">',
    `  <div class="brand" title="ChipCAD v${brandVersion}">`,
    '    <span>ChipCAD</span>',
    '  </div>',
    `  <span id="ver-btn-label">v${labelVersion}</span>`,
    '</header>',
  ].join('\n');
}

describe('release version check', () => {
  it('Cargo.toml and web/index.html agree in this checkout', () => {
    const toml = fs.readFileSync(path.join(ROOT, 'Cargo.toml'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
    const version = extractCargoVersion(toml);
    assert.ok(version, 'Cargo.toml [package] version must be readable');
    const shown = extractHtmlVersions(html);
    assert.equal(shown.brand, version, 'brand tooltip must match Cargo.toml');
    assert.equal(shown.label, version, '#ver-btn-label must match Cargo.toml');
    assert.deepEqual(compareVersions(version, html), []);
  });

  it('reports a mismatch in the brand tooltip', () => {
    const errors = compareVersions('0.1.42', htmlWith('0.1.41', '0.1.42'));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Brand tooltip says v0\.1\.41.*Cargo\.toml says v0\.1\.42/);
  });

  it('reports a mismatch in the version badge', () => {
    const errors = compareVersions('0.1.42', htmlWith('0.1.42', '0.1.43'));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /#ver-btn-label says v0\.1\.43.*Cargo\.toml says v0\.1\.42/);
  });

  it('reports both mismatches when every shown version is stale', () => {
    const errors = compareVersions('0.1.42', htmlWith('0.1.40', '0.1.41'));
    assert.equal(errors.length, 2);
  });

  it('reports missing version strings instead of passing silently', () => {
    assert.equal(extractCargoVersion('[package]\nname = "chipcad"\n'), null);
    assert.deepEqual(compareVersions(null, '<div class="brand" title="ChipCAD"></div>'), [
      'Could not read [package] version from Cargo.toml.',
      'Could not find the brand tooltip (title="ChipCAD vX.Y.Z") in web/index.html.',
      'Could not find #ver-btn-label (id="ver-btn-label">vX.Y.Z) in web/index.html.',
    ]);
  });
});
