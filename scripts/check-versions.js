'use strict';

// Checks that the version in Cargo.toml matches the ChipCAD version strings
// shown in web/index.html (the brand tooltip and the #ver-btn-label badge).
// Run with: node scripts/check-versions.js

const fs = require('node:fs');
const path = require('node:path');

function extractCargoVersion(tomlText) {
  const m = tomlText.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m);
  return m ? m[1] : null;
}

function extractHtmlVersions(htmlText) {
  const brand = htmlText.match(/<div class="brand" title="ChipCAD v([^"]+)">/);
  const label = htmlText.match(/<span id="ver-btn-label">v([^<]+)<\/span>/);
  return {
    brand: brand ? brand[1] : null,
    label: label ? label[1] : null,
  };
}

function compareVersions(cargoVersion, htmlText) {
  const errors = [];
  if (!cargoVersion) {
    errors.push('Could not read [package] version from Cargo.toml.');
  }

  const { brand, label } = extractHtmlVersions(htmlText);
  if (!brand) {
    errors.push('Could not find the brand tooltip (title="ChipCAD vX.Y.Z") in web/index.html.');
  } else if (cargoVersion && brand !== cargoVersion) {
    errors.push(`Brand tooltip says v${brand}, but Cargo.toml says v${cargoVersion}.`);
  }
  if (!label) {
    errors.push('Could not find #ver-btn-label (id="ver-btn-label">vX.Y.Z) in web/index.html.');
  } else if (cargoVersion && label !== cargoVersion) {
    errors.push(`#ver-btn-label says v${label}, but Cargo.toml says v${cargoVersion}.`);
  }
  return errors;
}

function main() {
  const root = path.resolve(__dirname, '..');
  const cargoPath = process.argv[2] || path.join(root, 'Cargo.toml');
  const htmlPath = process.argv[3] || path.join(root, 'web', 'index.html');
  const tomlText = fs.readFileSync(cargoPath, 'utf8');
  const htmlText = fs.readFileSync(htmlPath, 'utf8');
  const cargoVersion = extractCargoVersion(tomlText);
  const errors = compareVersions(cargoVersion, htmlText);
  if (errors.length > 0) {
    for (const err of errors) console.error(`version check: ${err}`);
    console.error('Update the version strings so Cargo.toml and web/index.html agree.');
    process.exit(1);
  }
  console.log(`Version check passed: Cargo.toml and web/index.html both say v${cargoVersion}.`);
}

module.exports = { extractCargoVersion, extractHtmlVersions, compareVersions };

if (require.main === module) {
  main();
}
