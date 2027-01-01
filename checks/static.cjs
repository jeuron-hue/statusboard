#!/usr/bin/env node
// statusboard static checks. No browser, no network; runs in under a second.
//
// What it guards:
//   - the Content-Security-Policy is present and lets the page talk only to this site and
//     the one Supabase project; no other web address appears anywhere in the app source
//   - every required file is present, and nothing outside the allowed set is committed
//   - the vendored files match their pinned sha256 (supabase-js 2.117.2, four fonts)
//   - the version places agree: APP_VERSION in js/app.js, CACHE_VERSION in sw.js, the
//     version line in index.html and package.json
//   - CHANGELOG.md: every heading gives version, release date and time; the newest is
//     APP_VERSION; newest first; each entry has a change line
//   - no secret-shaped strings in the app (service-role key, secret key, JWT); the one key
//     in the page is the publishable key
//   - no em dashes in any text file of ours
//   - the manifest's icons exist at the sizes it states, the service worker caches only
//     files that exist, and the PNGs carry no text or metadata chunks
//
// Run: node checks/static.cjs   (npm test runs it with the logic tests)

'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(ROOT, f));
const probs = [];
const fail = (m) => probs.push(m);

// CHANGELOG.md (versioning rule, 30/10/26).
// Every heading is "## <version>, dd/mm/yy HHMM hrs" with an optional ", <label>"; the
// version is vX.Y.Z, a legacy vN, or Brief. Newest first: the top entry is the current
// APP_VERSION, x.y.z versions strictly fall, times never rise going down, and every entry
// has at least one "- " change line.
function changelogProblems(text, appVersion) {
  const probs = [];
  const heads = [];
  const lines = text.split('\n');
  lines.forEach((l, i) => { if (l.startsWith('## ')) heads.push(i); });
  if (!heads.length) return ['no entries'];
  const cmp = (a, b) => { for (let k = 0; k < 3; k++) if (a[k] !== b[k]) return a[k] - b[k]; return 0; };
  let prevVer = null, prevStamp = null;
  heads.forEach((h, n) => {
    const m = lines[h].match(/^## (v\d+\.\d+\.\d+|v\d+|Brief), (\d\d)\/(\d\d)\/(\d\d) (\d\d)(\d\d) hrs(, .+)?$/);
    if (!m) { probs.push(`heading not "## vX.Y.Z, dd/mm/yy HHMM hrs": ${lines[h]}`); return; }
    const [, label, dd, mo, yy, hh, mi] = m;
    if (+dd < 1 || +dd > 31 || +mo < 1 || +mo > 12 || +hh > 23 || +mi > 59) probs.push(`bad date or time: ${lines[h]}`);
    if (n === 0 && label !== 'v' + appVersion) probs.push(`newest entry ${label} is not the current version v${appVersion}`);
    const stamp = yy + mo + dd + hh + mi;
    if (prevStamp && stamp > prevStamp) probs.push(`${label} is later than the entry above it`);
    prevStamp = stamp;
    const xyz = label.match(/^v(\d+)\.(\d+)\.(\d+)$/);
    if (xyz) {
      const v = xyz.slice(1).map(Number);
      if (prevVer && cmp(v, prevVer) >= 0) probs.push(`${label} is not below the version above it`);
      prevVer = v;
    }
    const body = lines.slice(h + 1, heads[n + 1] ?? lines.length);
    if (!body.some((l) => l.startsWith('- '))) probs.push(`${label} has no "- " change line`);
  });
  return probs;
}

// ---------- files ----------
const REQUIRED = [
  'index.html', 'manifest.webmanifest', 'sw.js', 'css/app.css', 'js/app.js', 'js/logic.js',
  'vendor/supabase-js-2.117.2.umd.js',
  'vendor/fonts/pt-sans-latin-400-normal.woff2', 'vendor/fonts/pt-sans-latin-700-normal.woff2',
  'vendor/fonts/pt-sans-narrow-latin-700-normal.woff2', 'vendor/fonts/pt-mono-latin-400-normal.woff2',
  'vendor/fonts/LICENSE-pt-sans.txt', 'vendor/fonts/LICENSE-pt-mono.txt',
  'img/dial.svg', 'img/dial-dead.svg', 'img/screw.svg', 'img/switch.svg',
  ...[16, 24, 32, 48, 64, 96, 128, 192, 256, 512].map((s) => `icons/icon-panel-${s}.png`), 'icons/icon-panel-maskable-512.png', 'icons/apple-touch-icon-panel.png',
  'supabase/migrations/0001_board.sql',
  'checks/static.cjs', 'checks/logic.test.cjs', 'checks/ui.test.cjs', 'checks/rig_push_test.py', 'tools/icons.py', 'tools/rig_push.py', 'tools/rig_news.py', 'tools/rig_alive.py', 'tools/rig_line.py', 'tools/rig_llm.py',
  'CHANGELOG.md', 'CLAUDE.md', 'README.md', 'package.json', 'package-lock.json', '.gitattributes', '.gitignore',
];
const ALLOWED_EXTRA = [/^supabase\/migrations\/\d{4}_[a-z0-9_]+\.sql$/, /^\.github\/.+/];
function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.name === '.git' || e.name === 'node_modules' || e.name === '__pycache__') continue;
    if (e.isDirectory()) walk(rel, out); else out.push(rel);
  }
  return out;
}
const files = walk('');
REQUIRED.forEach((f) => { if (!exists(f)) fail(`missing file ${f}`); });
files.forEach((f) => { if (!REQUIRED.includes(f) && !ALLOWED_EXTRA.some((r) => r.test(f))) fail(`file not in the allowed set: ${f}`); });

// ---------- vendored files ----------
const PINS = {
  'vendor/supabase-js-2.117.2.umd.js': '59d39487c3589843b410322d8a3d562ce022aba1e5ccb16898ef3fb2a0da2ecd',
  'vendor/fonts/pt-sans-latin-400-normal.woff2': '7b6b054dbd6b547550ede13042c59703501b6bd19292985017a74cc5121589bc',
  'vendor/fonts/pt-sans-latin-700-normal.woff2': '0b2503281880db32639191fb4e04fa7c7bc381ea7413b2bb4f91dc4e37971d5f',
  'vendor/fonts/pt-sans-narrow-latin-700-normal.woff2': 'cef6bdfc25d241bd5a69eb32fe3ca491f2b53b497a3575585b88f1645f6a3479',
  'vendor/fonts/pt-mono-latin-400-normal.woff2': 'a21025f59d71e22af5a6f3152d2af0e79ec4a6062aff4f0a39542b97ec1c10dd',
};
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex');
for (const [f, want] of Object.entries(PINS)) if (exists(f) && sha(f) !== want) fail(`${f} sha256 ${sha(f)} is not the pinned ${want}`);

// ---------- versions ----------
const appJs = exists('js/app.js') ? read('js/app.js') : '';
const html = exists('index.html') ? read('index.html') : '';
const swJs = exists('sw.js') ? read('sw.js') : '';
const appVersion = (appJs.match(/const APP_VERSION = '(\d+\.\d+\.\d+)';/) || [])[1];
const cacheVersion = (swJs.match(/const CACHE_VERSION = '(\d+\.\d+\.\d+)';/) || [])[1];
const htmlVersion = (html.match(/<span id="version">v(\d+\.\d+\.\d+)<\/span>/) || [])[1];
const pkgVersion = exists('package.json') ? JSON.parse(read('package.json')).version : undefined;
if (!appVersion) fail('APP_VERSION not found in js/app.js');
[['sw.js CACHE_VERSION', cacheVersion], ['index.html version line', htmlVersion], ['package.json version', pkgVersion]]
  .forEach(([n, v]) => { if (v !== appVersion) fail(`${n} is ${v}, APP_VERSION is ${appVersion}`); });
if (exists('CHANGELOG.md')) changelogProblems(read('CHANGELOG.md'), appVersion).forEach((p) => fail('CHANGELOG.md: ' + p));

// ---------- CSP and web addresses ----------
const SUPA = 'https://nnnnonspfljdkrxstslw.supabase.co';
const JOURNAL = 'https://claude.ai/project/019ec409-5a04-7023-8a1c-0137cf9d699b'; // banner link (20/12/26)
const ADDRESSES_OK = [SUPA, 'https://claude.ai/', JOURNAL]; // the board, where the Open button may go, the Daily Journaling project
const csp = (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/) || [])[1];
if (!csp) fail('no Content-Security-Policy meta in index.html');
else {
  const dir = Object.fromEntries(csp.split(';').map((s) => s.trim().split(/\s+/)).filter((a) => a[0]).map((a) => [a[0], a.slice(1).join(' ')]));
  const want = { 'default-src': "'self'", 'script-src': "'self'", 'style-src': "'self'", 'font-src': "'self'", 'connect-src': `'self' ${SUPA}`, 'object-src': "'none'", 'base-uri': "'none'" };
  for (const [k, v] of Object.entries(want)) if (dir[k] !== v) fail(`CSP ${k} is "${dir[k]}", want "${v}"`);
}
const APP_SOURCE = ['index.html', 'js/app.js', 'js/logic.js', 'css/app.css', 'sw.js', 'manifest.webmanifest'];
for (const f of APP_SOURCE.filter(exists)) {
  for (const m of read(f).matchAll(/(?:https?:|wss?:)\/\/[^\s'"`)<>;]+/g)) if (!ADDRESSES_OK.includes(m[0])) fail(`${f} names another web address: ${m[0]}`);
  if (/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b/.test(read(f).replace(/\/\/.*$/gm, '')) && f !== 'sw.js') fail(`${f} makes its own network call`);
}

// ---------- secrets ----------
for (const f of files.filter((f) => !f.startsWith('vendor/') && !/\.(png|woff2)$/.test(f))) {
  const s = read(f);
  if (/sb_se[c]ret_[A-Za-z0-9]/.test(s)) fail(`${f} holds something shaped like a Supabase secret key`);
  if (/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(s)) fail(`${f} holds something shaped like a JWT`);
  if (/(?:SUPABASE_SERVICE_ROLE_KEY\s*=\s*\S|BOARD_RIG_TOKEN\s*=\s*['"]?[A-Za-z0-9]{16})/.test(s)) fail(`${f} mentions a service-role key or token value`);
  if (/\u2014/.test(s)) fail(`${f} has an em dash`);
}
const keys = appJs.match(/sb_[a-z]+_[A-Za-z0-9_-]+/g) || [];
if (keys.length !== 1 || !keys[0].startsWith('sb_publishable_')) fail(`js/app.js should hold exactly one key, the publishable one; found ${keys.join(', ') || 'none'}`);
if (/service_role/.test(appJs + html)) fail('the app names service_role');

// ---------- manifest, service worker, images ----------
function pngInfo(f) {
  const b = fs.readFileSync(path.join(ROOT, f));
  const chunks = [];
  let p = 8;
  while (p < b.length) { const len = b.readUInt32BE(p); chunks.push(b.toString('ascii', p + 4, p + 8)); p += 12 + len; }
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), chunks };
}
if (exists('manifest.webmanifest')) {
  const man = JSON.parse(read('manifest.webmanifest'));
  if (man.display !== 'standalone') fail('manifest display is not standalone');
  // The browser reads a relative id against the site root, not this folder, so "./" would be
  // jeuron-hue.github.io/ and clash with any other app there that does the same (21/12/26).
  if (man.id !== '/statusboard/') fail(`manifest id is ${JSON.stringify(man.id)}, must be "/statusboard/" so no other app on this site shares it`);
  if (!man.icons.some((i) => i.purpose === 'maskable')) fail('manifest has no maskable icon');
  // Windows shows 16 to 64 px in the taskbar, Start menu and window: drawn sizes, not shrunk ones.
  [16, 24, 32, 48, 64, 256].forEach((s) => { if (!man.icons.some((i) => i.sizes === `${s}x${s}` && i.purpose === 'any')) fail(`manifest has no ${s} px icon for Windows`); });
  man.icons.forEach((i) => {
    if (!exists(i.src)) { fail(`manifest icon ${i.src} missing`); return; }
    const { w, h } = pngInfo(i.src);
    if (`${w}x${h}` !== i.sizes) fail(`${i.src} is ${w}x${h}, manifest says ${i.sizes}`);
  });
}
const shell = [...swJs.matchAll(/^\s+'([^']+)',$/gm)].map((m) => m[1]).filter((u) => u !== './');
if (!shell.length) fail('sw.js SHELL list not found');
shell.forEach((u) => { if (!exists(u)) fail(`sw.js caches ${u}, which does not exist`); });
['css/app.css', 'js/app.js', 'js/logic.js', 'vendor/supabase-js-2.117.2.umd.js'].forEach((u) => { if (!shell.includes(u)) fail(`sw.js does not cache ${u}`); });
if (!/url\.origin !== self\.location\.origin\) return/.test(swJs)) fail('sw.js must leave other origins alone');
const PNG_OK = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'sRGB', 'gAMA', 'pHYs']);
files.filter((f) => f.endsWith('.png')).forEach((f) => pngInfo(f).chunks.forEach((c) => { if (!PNG_OK.has(c)) fail(`${f} has a ${c} chunk`); }));

module.exports = { changelogProblems };
if (require.main === module) {
  if (probs.length) { console.error('static check FAILED:\n- ' + probs.join('\n- ')); process.exit(1); }
  console.log(`static check passed (${files.length} files, v${appVersion})`);
}
