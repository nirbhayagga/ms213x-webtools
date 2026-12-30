// SPDX-License-Identifier: MIT
// The demo route (?demo=<state>) and src/ui.js: every state renders on the page as it is, and
// nothing on that route can reach a device.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { html, makePage } from './page.js';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const imports = (source) => [...source.matchAll(/\bimport\b[^'"]*['"]([^'"]+)['"]/g)].map((m) => m[1]);

test('the demo route cannot reach a device', () => {
  // What the demo loads: main.js -> demo.js -> ui.js -> links.js and version.js, and nothing else
  assert.deepEqual(imports(read('src/demo.js')), ['./ui.js']);
  assert.deepEqual(imports(read('src/ui.js')), ['./links.js', './version.js']);
  assert.deepEqual(imports(read('src/links.js')), []);
  assert.deepEqual(imports(read('src/version.js')), []);
  const main = read('src/main.js');
  assert.deepEqual(imports(main).sort(), ['./app.js', './demo.js']);
  assert.match(main, /if \(demo !== null\) import\('\.\/demo\.js'\)[^\n]*\nelse import\('\.\/app\.js'\);/);
  assert.match(html, /<script type="module" src="src\/main\.js"><\/script>/);
  assert.equal([...html.matchAll(/<script/g)].length, 1);
  for (const name of ['src/demo.js', 'src/ui.js', 'src/links.js', 'src/version.js', 'src/main.js']) {
    const code = read(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/\.hid\b|requestDevice|getDevices|FeatureReport|\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(code), name);
  }
});

test('every demo state renders, without touching navigator.hid, and the README lists it', async () => {
  const touched = [];
  const trap = new Proxy({}, { get: (_, key) => { touched.push(String(key)); return undefined; } });
  Object.defineProperty(globalThis, 'navigator', { value: { get hid() { touched.push('hid'); return trap; } }, configurable: true });
  const page = makePage();
  globalThis.document = { getElementById: page.$ };
  try {
    const { STATES, show } = await import('../src/demo.js');
    const readme = read('README.md');
    const names = Object.keys(STATES);
    assert.ok(names.length >= 20);
    for (const name of names) {
      show(name);
      assert.ok(readme.includes(`\`${name}\``), `the README does not list the demo state ${name}`);
      assert.equal(page.$('demo-note').hidden, false);
    }
    assert.deepEqual(touched, []);
    // the demo wires no button of the page except the ones that only change what is shown
    const wired = [...page.elements.values()].filter((e) => Object.keys(e.listeners).length).map((e) => e.id);
    assert.deepEqual(wired.sort(), ['copy-log', 'toggle-2', 'toggle-3']);

    const $ = page.$;
    show('start');
    assert.equal($('connect').disabled, false);
    assert.equal($('body-2').hidden, true);
    assert.equal($('step-1').className, 'step is-open is-current');
    assert.equal($('step-4').className, 'step is-locked');
    assert.equal($('flash-hint').textContent, 'Connect a card first.');

    show('unsupported');
    assert.equal($('no-webhid').hidden, false);
    assert.equal($('connect').disabled, true);

    show('connected-stock');
    assert.match($('card-runs').textContent, /^Stock firmware/);
    assert.match($('card-note').textContent, /about a minute/);
    assert.equal($('restart-row').hidden, true);
    assert.equal($('step-2').className, 'step is-open is-current');
    assert.equal($('flash').disabled, true);

    show('connected-open');
    assert.equal($('restart-row').hidden, false);
    assert.equal($('card-build').textContent, '6bff1cea, commit 412');

    show('connected-rom');
    assert.equal($('rom-note').hidden, false);
    assert.equal($('board-details').open, true);

    show('writing');
    assert.equal($('busy').hidden, false);
    assert.equal($('flash').disabled, true);
    assert.equal($('connect').disabled, true);
    assert.equal($('text-write').textContent, 'Writing page 140 of 248');
    assert.equal($('time-write').textContent, '0:06 so far');

    show('restarting');
    assert.equal($('busy').hidden, true, 'the card may be unplugged once the write is over');

    const outcomes = { 'done-restarted': 'restarted', 'done-replug': 'replug', 'done-check': 'check', 'restart-rom': 'rom',
      refused: 'refused', trouble: 'trouble', 'failed-write': 'broken', 'failed-readback': 'unread', mismatch: 'mismatch' };
    for (const [name, kind] of Object.entries(outcomes)) {
      show(name);
      for (const other of Object.values(outcomes)) assert.equal($(`out-${other}`).hidden, other !== kind, `${name}: out-${other}`);
      assert.equal($('busy').hidden, true);
      const done = ['restarted', 'replug', 'check'].includes(kind);
      assert.equal($('step-5').className, done ? 'step is-done' : 'step is-locked', name);
    }
    show('failed-write');
    assert.match($('step-4').className, /is-problem/);
    assert.equal($('out-broken-serial').hidden, false);
    assert.equal($('flash').textContent, 'Write again');
    show('refused');
    assert.match($('image-warn').textContent, /for the MS2130\. The card is an MS2131/);
  } finally {
    delete globalThis.document;
  }
});

test('every element src/ui.js and src/demo.js name is in the page, and the page has no outside address', () => {
  for (const name of ['src/ui.js', 'src/demo.js']) {
    const ids = new Set([...read(name).matchAll(/(?:\$|show|text)\('([^']+)'/g)].map((m) => m[1]));
    assert.ok(ids.size > 1);
    for (const id of ids) assert.ok(html.includes(`id="${id}"`), `${name}: index.html has no #${id}`);
  }
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
  // The one address in it is its own: the published page, for links to it and their preview
  assert.ok(!/https?:\/\/(?!localhost|ms213x-webtools\.pages\.dev\/)/.test(body));
  assert.match(html, /script-src 'self'; style-src 'self'; connect-src 'self' https:\/\/api\.github\.com;/);
  assert.ok(!/<style|style="|onclick=|<script>(?!<)/.test(html), 'no inline styles or scripts');
});
