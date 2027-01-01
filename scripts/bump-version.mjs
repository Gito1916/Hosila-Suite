#!/usr/bin/env node
/**
 * Hosila Suite — Version Control & Release Note Helper
 *
 * Usage:
 *   node scripts/bump-version.mjs <pms|ims|pos> <patch|minor|major|X.Y.Z> "<summary>" [--kind added|improved|fixed] [--note "Bullet detail"]
 *
 * Examples:
 *   node scripts/bump-version.mjs pos patch "Fix receipt printer paper cut delay" --kind fixed
 *   node scripts/bump-version.mjs pos 1.2.0 "Add equal bill split shortcut" --kind added --note "Divide any bill equally by N guests from the payment sheet."
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SUITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.join(SUITE_ROOT, 'Hosila Website');
const RELEASES_MD_DIR = path.join(WEB_DIR, 'releases-md');

const PRODUCTS = {
  pms: {
    id: 'hosila-pms',
    label: 'Hosila PMS',
    fileName: 'Hosila-PMS-Setup.exe',
    dir: path.join(SUITE_ROOT, 'Hosila PMS'),
    pkgJson: path.join(SUITE_ROOT, 'Hosila PMS', 'package.json'),
  },
  ims: {
    id: 'hosila-ims',
    label: 'Hosila IMS',
    fileName: 'Hosila-IMS-Setup.exe',
    dir: path.join(SUITE_ROOT, 'Hosila IMS'),
    pkgJson: path.join(SUITE_ROOT, 'Hosila IMS', 'package.json'),
    tauriConf: path.join(SUITE_ROOT, 'Hosila IMS', 'src-tauri', 'tauri.conf.json'),
    cargoToml: path.join(SUITE_ROOT, 'Hosila IMS', 'src-tauri', 'Cargo.toml'),
  },
  pos: {
    id: 'hosila-pos',
    label: 'Hosila POS',
    fileName: 'Hosila-POS-Setup.exe',
    dir: path.join(SUITE_ROOT, 'Hosila POS'),
    pkgJson: path.join(SUITE_ROOT, 'Hosila POS', 'package.json'),
    tauriConf: path.join(SUITE_ROOT, 'Hosila POS', 'src-tauri', 'tauri.conf.json'),
    cargoToml: path.join(SUITE_ROOT, 'Hosila POS', 'src-tauri', 'Cargo.toml'),
  },
};

function parseSemver(v) {
  const m = String(v).trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function computeNextVersion(current, spec) {
  if (parseSemver(spec)) return spec.trim();
  const cur = parseSemver(current);
  if (!cur) throw new Error(`Cannot parse current version "${current}".`);
  const [maj, min, pat] = cur;
  if (spec === 'major') return `${maj + 1}.0.0`;
  if (spec === 'minor') return `${maj}.${min + 1}.0`;
  if (spec === 'patch') return `${maj}.${min}.${pat + 1}`;
  throw new Error(`Invalid version spec "${spec}". Use patch, minor, major, or X.Y.Z.`);
}

function updateJsonVersion(filePath, nextVer) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const updated = raw.replace(/("version"\s*:\s*)"[^"]+"/, `$1"${nextVer}"`);
  fs.writeFileSync(filePath, updated, 'utf8');
}

function updateCargoVersion(filePath, nextVer) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const updated = raw.replace(/^version\s*=\s*"[^"]+"/m, `version = "${nextVer}"`);
  fs.writeFileSync(filePath, updated, 'utf8');
}

function main() {
  const args = process.argv.slice(2);
  const key = (args[0] || '').toLowerCase();
  const verSpec = args[1];
  const summary = args[2];

  if (!PRODUCTS[key] || !verSpec || !summary) {
    console.error(
      'Usage: node scripts/bump-version.mjs <pms|ims|pos> <patch|minor|major|X.Y.Z> "<summary>" [--kind added|improved|fixed] [--note "..."]'
    );
    process.exit(1);
  }

  let kind = 'improved';
  const notes = [];
  for (let i = 3; i < args.length; i++) {
    if (args[i] === '--kind' && args[i + 1]) {
      kind = args[++i].toLowerCase();
    } else if (args[i] === '--note' && args[i + 1]) {
      notes.push(args[++i]);
    }
  }

  const prod = PRODUCTS[key];
  const pkg = JSON.parse(fs.readFileSync(prod.pkgJson, 'utf8'));
  const nextVer = computeNextVersion(pkg.version, verSpec);

  updateJsonVersion(prod.pkgJson, nextVer);
  if (prod.tauriConf && fs.existsSync(prod.tauriConf)) updateJsonVersion(prod.tauriConf, nextVer);
  if (prod.cargoToml && fs.existsSync(prod.cargoToml)) updateCargoVersion(prod.cargoToml, nextVer);

  const today = new Date().toISOString().slice(0, 10);
  const heading =
    kind === 'fixed' ? '### Fixed' : kind === 'added' ? '### Added' : '### Improved';
  const bulletLines = (notes.length > 0 ? notes : [summary]).map((n) => `- ${n}`).join('\n');

  const mdPath = path.join(RELEASES_MD_DIR, `${key}-${nextVer}.md`);
  const mdContent = `---
product: "${prod.id}"
productLabel: "${prod.label}"
version: "${nextVer}"
publishedAt: "${today}"
channel: "stable"
fileName: "${prod.fileName}"
downloadUrl: "/api/download/${prod.id}"
summary: "${summary.replace(/"/g, '\\"')}"
highlights:
  - "${summary.replace(/"/g, '\\"')}"
breakingChanges: false
---

${heading}
${bulletLines}
`;
  fs.writeFileSync(mdPath, mdContent, 'utf8');

  console.log(`[OK] Bumped ${prod.label}: v${pkg.version} -> v${nextVer}`);
  console.log(`[OK] Wrote release note: ${path.relative(SUITE_ROOT, mdPath)}`);

  execFileSync(process.execPath, [path.join(WEB_DIR, 'scripts', 'sync-site.mjs')], {
    cwd: WEB_DIR,
    stdio: 'inherit',
  });
}

main();
