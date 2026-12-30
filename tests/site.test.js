// SPDX-License-Identifier: MIT
// The published site as a set of files: what scripts/collect-site.mjs copies (the deploy
// workflow runs the same script), and what has to hold between those files. Nothing is fetched;
// firmware/ is left out, as it only exists after scripts/fetch-firmware.mjs.
// _headers is read as Cloudflare Pages is understood to read it. Whether Pages really sends
// the headers can only be seen on the published site.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, relative } from 'node:path';

import { collectSite, parseArgs, SITE_FILES, ROOT } from '../scripts/collect-site.mjs';

const ORIGIN = 'https://ms213x-webtools.pages.dev';
const PAGES = ['index.html', '404.html'];

let site;
before(() => {
  site = join(mkdtempSync(join(tmpdir(), 'site-test-')), 'site');
  collectSite({ out: site, firmware: false });
});
after(() => rmSync(join(site, '..'), { recursive: true, force: true }));

const read = (name) => readFileSync(join(site, name), 'utf8');
const isFile = (path) => existsSync(join(site, path)) && statSync(join(site, path)).isFile();

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name), base) : [relative(base, join(dir, e.name)).split('\\').join('/')]);
}

/** Every tag of a page as { tag, attrs } (attribute values in double quotes, as the pages write them) */
function tags(html) {
  const out = [];
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    const attrs = {};
    for (const a of m[2].matchAll(/([a-z:-]+)\s*=\s*"([^"]*)"/gi)) attrs[a[1].toLowerCase()] = a[2];
    out.push({ tag: m[1].toLowerCase(), attrs });
  }
  return out;
}

/** The addresses a page refers to: href and src, and the meta tags that hold one */
function references(html) {
  const refs = [];
  for (const { tag, attrs } of tags(html)) {
    if (attrs.href !== undefined) refs.push(attrs.href);
    if (attrs.src !== undefined) refs.push(attrs.src);
    if (tag === 'meta' && /^(og:url|og:image|twitter:image)$/.test(attrs.property ?? attrs.name ?? '')) refs.push(attrs.content);
  }
  return refs;
}

/** The file of the site an address of `page` means, or null when it points outside the site */
function siteFile(ref, page) {
  let path;
  if (ref.startsWith(`${ORIGIN}/`)) path = ref.slice(ORIGIN.length);
  else if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) return null;
  else path = ref.startsWith('/') ? ref : `/${posix.join(posix.dirname(page), ref)}`;
  path = posix.normalize(path.split(/[?#]/)[0]);
  if (path.startsWith('/..')) return null;
  return path === '/' ? 'index.html' : path.slice(1);
}

const meta = (html, key) => tags(html).find((t) => t.tag === 'meta' &&
  [t.attrs.name, t.attrs.property, t.attrs['http-equiv']].includes(key))?.attrs.content ?? null;

/** A Content-Security-Policy as { directive: [sources, sorted] } */
function parseCsp(text) {
  const out = {};
  for (const part of text.split(';').map((p) => p.trim()).filter(Boolean)) {
    const [name, ...sources] = part.split(/\s+/);
    assert.ok(!(name in out), `${name} is in the policy twice`);
    out[name] = sources.sort();
  }
  return out;
}

/**
 * _headers as Cloudflare Pages reads it: "#" comments, a line that starts at the left edge is a
 * path, the indented "Name: value" lines after it are its headers. Anything else fails.
 * Returns [{ path, headers: { 'lower-case-name': value } }].
 */
function parseHeaders(text) {
  const rules = [];
  for (const [i, line] of text.split('\n').entries()) {
    const where = `_headers line ${i + 1}`;
    assert.ok(line.length <= 2000, `${where}: longer than the 2000 characters Pages reads`);
    assert.ok(!line.includes('\r') && !line.includes('\t'), `${where}: a tab or a carriage return`);
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      assert.match(line, /^(\/|https:\/\/)\S*$/, `${where}: not a path`);
      assert.ok(!rules.some((r) => r.path === line), `${where}: ${line} is there twice`);
      rules.push({ path: line, headers: {} });
      continue;
    }
    const m = /^\s+([A-Za-z0-9-]+):\s+(\S.*)$/.exec(line.trimEnd());
    assert.ok(m, `${where}: not "Name: value"`);
    assert.ok(rules.length, `${where}: a header before any path`);
    const headers = rules[rules.length - 1].headers;
    const name = m[1].toLowerCase();
    assert.ok(!(name in headers), `${where}: ${m[1]} is set twice for one path`);
    headers[name] = m[2];
  }
  assert.ok(rules.length <= 100, 'Pages reads at most 100 rules');
  for (const r of rules) assert.ok(Object.keys(r.headers).length, `${r.path} has no headers`);
  return rules;
}

test('the site is the listed files and nothing else', () => {
  assert.deepEqual(readdirSync(site).sort(), [...SITE_FILES].sort());
  assert.deepEqual(walk(join(site, 'src')).sort(), walk(join(ROOT, 'src')).sort());
  for (const name of ['README.md', 'tests', 'scripts', 'package.json', '.github', '.git']) {
    assert.ok(!existsSync(join(site, name)), `${name} is not part of the site`);
  }
});

test('collecting needs firmware/ unless it is told otherwise, and never writes over a site', () => {
  const empty = mkdtempSync(join(tmpdir(), 'site-test-'));
  try {
    assert.throws(() => collectSite({ root: empty, out: join(empty, 'site') }), /index\.html is missing/);
    assert.throws(() => collectSite({ out: site, firmware: false }), /is not empty/);
    if (!existsSync(join(ROOT, 'firmware'))) {
      assert.throws(() => collectSite({ out: join(empty, 'site') }), /firmware\/ is missing/);
      assert.ok(!existsSync(join(empty, 'site')), 'nothing is written when something is missing');
    }
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
  assert.deepEqual(parseArgs([], '/r'), { root: '/r', out: join('/r', 'site'), firmware: true });
  assert.equal(parseArgs(['--no-firmware', '--out', '/x/y']).firmware, false);
  assert.equal(parseArgs(['--out', '/x/y']).out, '/x/y');
  assert.throws(() => parseArgs(['--out']), /usage/);
  assert.throws(() => parseArgs(['site']), /usage/);
});

test('the version the page shows is the one in package.json', async () => {
  // package.json is not part of the site, so the page has its own copy in src/version.js
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const { VERSION } = await import('../src/version.js');
  assert.equal(VERSION, pkg.version);
  assert.ok(existsSync(join(site, 'src', 'version.js')), 'published with the page');
  assert.match(read('index.html'), /version <span id="page-version"><\/span>/);
});

test('the build command publishes what this test looks at', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  // tests first, so a failing test publishes nothing; then the firmware, then the one list of files
  assert.equal(pkg.scripts.build, 'node --test && node scripts/fetch-firmware.mjs && node scripts/collect-site.mjs');
  assert.ok(!existsSync(join(ROOT, '.github/workflows/deploy.yml')), 'no workflow holds a Cloudflare token');
});

test('every file a page refers to is in the site, and nothing points outside it', () => {
  for (const page of PAGES) {
    const refs = references(read(page));
    assert.ok(refs.length >= 3, `${page} refers to its stylesheet and icons at least`);
    for (const ref of refs) {
      const file = siteFile(ref, page);
      assert.ok(file !== null, `${page}: ${ref} points outside the site`);
      assert.ok(isFile(file), `${page}: ${ref} is not in the site (${file})`);
    }
  }
  // The preview tags are read by other sites, which need whole addresses
  const index = read('index.html');
  assert.equal(tags(index).find((t) => t.tag === 'link' && t.attrs.rel === 'canonical').attrs.href, `${ORIGIN}/`);
  assert.equal(meta(index, 'og:url'), `${ORIGIN}/`);
  assert.equal(meta(index, 'og:image'), `${ORIGIN}/og.png`);
  for (const key of ['description', 'og:title', 'og:description', 'og:image:alt', 'twitter:card', 'theme-color']) {
    assert.ok(meta(index, key), `index.html has ${key}`);
  }
  assert.ok(meta(index, 'description').length <= 200, 'a description that fits a search result');
});

test('the scripts only import files of the site', () => {
  const files = walk(join(site, 'src'));
  assert.ok(files.includes('main.js'));
  for (const file of files) {
    const code = read(`src/${file}`);
    const specs = [...code.matchAll(/\bfrom\s+'([^']+)'/g), ...code.matchAll(/\bimport\s*\(\s*'([^']+)'\s*\)/g),
      ...code.matchAll(/^import\s+'([^']+)'/gm)].map((m) => m[1]);
    for (const spec of specs) {
      assert.match(spec, /^\.\.?\//, `src/${file}: ${spec} is not a file of the site`);
      const target = siteFile(spec, `src/${file}`);
      assert.ok(target !== null && isFile(target), `src/${file}: ${spec} is not in the site`);
    }
  }
});

test('404.html is in the page\'s style, links home and works from any folder', () => {
  const html = read('404.html');
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>[^<]*not found[^<]*<\/title>/i);
  assert.equal(meta(html, 'robots'), 'noindex');
  const links = tags(html).filter((t) => t.tag === 'a');
  assert.ok(links.some((a) => a.attrs.href === '/'), 'a link to the page');
  const refs = references(html);
  assert.ok(refs.includes('/style.css'));
  for (const ref of refs) assert.ok(ref.startsWith('/'), `${ref} has to start at the root: 404.html is shown for any address`);
  assert.ok(!/<script/i.test(html), 'no script');
});

test('_headers: the headers the site is meant to send', () => {
  const rules = parseHeaders(read('_headers'));
  const all = rules.find((r) => r.path === '/*')?.headers;
  assert.ok(all, 'a rule for every address');
  assert.equal(all['x-content-type-options'], 'nosniff');
  assert.equal(all['x-frame-options'], 'DENY');
  assert.equal(all['strict-transport-security'], 'max-age=31536000');
  assert.equal(all['referrer-policy'], 'no-referrer');
  assert.equal(all['cross-origin-opener-policy'], 'same-origin');
  assert.ok(all['content-security-policy']);

  const allowed = Object.fromEntries(all['permissions-policy'].split(',').map((p) => p.trim().split('=')));
  assert.equal(allowed.hid, '(self)', 'WebHID for the page itself');
  for (const [feature, who] of Object.entries(allowed)) {
    if (feature !== 'hid') assert.equal(who, '()', `${feature} is switched off`);
  }
  for (const feature of ['usb', 'serial', 'camera', 'microphone', 'geolocation']) assert.ok(feature in allowed, feature);

  // Pages joins the values of every rule that matches an address. Only "/*" may overlap with
  // another rule, so no header may be set both there and elsewhere.
  const others = rules.filter((r) => r.path !== '/*');
  for (const r of others) {
    for (const name of Object.keys(r.headers)) assert.ok(!(name in all), `${name} is set for /* and for ${r.path}`);
  }
  // What must never be served stale: the page, its scripts and style, the firmware and its index
  for (const path of ['/', '/style.css', '/src/*', '/firmware/*']) {
    assert.equal(rules.find((r) => r.path === path)?.headers['cache-control'], 'no-cache', path);
  }
  for (const r of others) {
    assert.deepEqual(Object.keys(r.headers), ['cache-control'], r.path);
    const first = r.path.split('/')[1].replace('*', '');
    assert.ok(first === '' || first === 'firmware' || existsSync(join(site, first)), `${r.path} matches nothing in the site`);
  }
});

test('the policy in _headers and the ones in the pages agree', () => {
  const sent = parseCsp(parseHeaders(read('_headers')).find((r) => r.path === '/*').headers['content-security-policy']);
  assert.deepEqual(sent['frame-ancestors'], ["'none'"]);
  assert.deepEqual(sent['default-src'], ["'none'"]);
  const { 'frame-ancestors': _, ...rest } = sent;

  // index.html: the same policy, less the one directive a meta tag cannot set
  assert.deepEqual(parseCsp(meta(read('index.html'), 'Content-Security-Policy')), rest);

  // 404.html: no script and no requests, and otherwise nothing the header would not allow
  const notFound = parseCsp(meta(read('404.html'), 'Content-Security-Policy'));
  assert.ok(!('script-src' in notFound) && !('connect-src' in notFound));
  for (const [name, sources] of Object.entries(notFound)) assert.deepEqual(sources, sent[name], name);

  for (const [name, sources] of Object.entries(sent)) {
    for (const s of sources) {
      assert.ok(!/unsafe|^\*$|^data:$|^https?:$/.test(s), `${name} ${s} is wider than the page needs`);
    }
  }
});

test('the pictures are what the pages say they are', () => {
  const png = readFileSync(join(site, 'og.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'a PNG');
  assert.equal(png.toString('latin1', 12, 16), 'IHDR');
  const index = read('index.html');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  assert.equal(meta(index, 'og:image:width'), '1200');
  assert.equal(meta(index, 'og:image:height'), '630');
  assert.equal(meta(index, 'og:image:type'), 'image/png');
  assert.ok(png.length < 300 * 1024, 'small enough for a preview');

  const ico = readFileSync(join(site, 'favicon.ico'));
  assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0], 'an icon file');
  assert.ok(ico.readUInt16LE(4) >= 1);

  // The icon is drawn in the file itself: no script, no style and nothing loaded from elsewhere
  const svg = read('favicon.svg');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 32 32">/);
  assert.ok(!/<script|<style|<image|<use|href=|style=|url\(/i.test(svg));
});

test('robots.txt lets the page be found and keeps the firmware files out', () => {
  const lines = read('robots.txt').split('\n').map((l) => l.trim()).filter(Boolean);
  assert.equal(lines[0], 'User-agent: *');
  assert.ok(lines.includes('Allow: /'));
  assert.ok(lines.includes('Disallow: /firmware/'));
  assert.ok(!lines.includes('Disallow: /'));
});
