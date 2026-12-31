// SPDX-License-Identifier: MIT
// src/app.js with a stand-in for the page: just enough of document, window and navigator.hid to
// click through connect, backup, verify and write on a simulated card. No browser is involved,
// so this checks the page's logic and wiring, not how it looks or what a real browser does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SimCard, makeImage, SERIAL_ADDR } from './sim.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

test('every element the script asks for is in the page', () => {
  const ids = new Set([...source.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));
  assert.ok(ids.size > 10);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `index.html has no #${id}`);
});

test('the page may only ask its own origin and the GitHub release list', () => {
  assert.match(html, /Content-Security-Policy[^>]*default-src 'none'[^>]*connect-src 'self' https:\/\/api\.github\.com;/s);
  // src/app.js itself asks nothing: every request is in src/hosted.js (tests/hosted.test.js)
  assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(source.replace(/\/\*[\s\S]*?\*\//g, '')));
  const asks = readFileSync(new URL('../src/hosted.js', import.meta.url), 'utf8').match(/fetchFn\([^)]*\)/g);
  assert.deepEqual(asks, ["fetchFn(INDEX_URL, { cache: 'no-cache' })", 'fetchFn(url)', "fetchFn(FIRMWARE_DIR + file.path, { cache: 'no-cache' })"]);
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
  // The one address in it is its own: the published page, for links to it and their preview
  assert.ok(!/https?:\/\/(?!localhost|ms213x-webtools\.pages\.dev\/)/.test(body));
});

test('connect, backup, verify and write on a simulated card', async () => {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      const listeners = {};
      elements.set(id, {
        id, hidden: new RegExp(`id="${id}"[^>]*hidden`).test(html),
        disabled: false, textContent: '', value: '', checked: false, files: [], className: '',
        addEventListener: (type, fn) => { listeners[type] = fn; },
        fire: (type) => listeners[type]?.({}),
        click() { this.clicked = (this.clicked ?? 0) + 1; return listeners.click?.({}); },
      });
    }
    return elements.get(id);
  };
  const card = new SimCard({ pid: 0x2131, kind: 'stock' }).load(makeImage(0x2131, { seed: 7 }));
  const sn = [3, 1, 4, 1, 5, 9, 2, 6];
  card.flash.set(sn, SERIAL_ADDR);
  const before = card.flash.slice(0, 0x10000);
  const hid = { requestDevice: async () => [card.hidDevice()], addEventListener() {} };
  const confirms = [];
  const blobs = [];

  globalThis.document = { getElementById: element };
  globalThis.window = { isSecureContext: true, addEventListener() {}, confirm: (t) => { confirms.push(t); return true; } };
  Object.defineProperty(globalThis, 'navigator', { value: { hid }, configurable: true });
  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = (blob) => { blobs.push(blob); return `blob:test/${blobs.length}`; };

  try {
    await import('../src/app.js');
    const $ = element;
    assert.equal($('no-webhid').hidden, true);
    assert.equal($('backup').disabled, true);
    assert.equal($('flash').disabled, true);

    await $('connect').click();
    assert.equal($('card-status').textContent, 'MS2131, running the stock firmware');
    assert.equal($('backup').disabled, false);
    assert.equal($('flash').disabled, true);

    // an image, but no backup yet: verify is allowed, writing is not
    const image = makeImage(0x2131);
    $('image').files = [{ name: 'new.bin', arrayBuffer: async () => image.buffer.slice(0) }];
    await $('image').fire('change');
    assert.match($('image-status').textContent, /^new\.bin: 53462 bytes, valid image, for the MS2131\.$/);
    assert.equal($('verify').disabled, false);
    assert.equal($('flash').disabled, true);
    assert.match($('flash-hint').textContent, /Back up first/);

    await $('backup').click();
    assert.equal(blobs.length, 1);
    assert.deepEqual(Buffer.from(await blobs[0].arrayBuffer()), Buffer.from(before));
    assert.match($('backup-link').download, /^ms2131-backup-\d{8}-\d{6}\.bin$/);
    assert.equal($('backup-link').clicked, 1);
    assert.equal($('result').className, 'notice ok');
    assert.equal($('flash').disabled, false);

    await $('verify').click();
    assert.equal($('result').className, 'notice bad');
    assert.match($('result').textContent, /^DIFFERENT at 0x00030: flash /);
    assert.ok(card.untouched());

    await $('flash').click();
    assert.equal(confirms.length, 1);
    assert.match(confirms[0], /Write new\.bin to the MS2131\?/);
    assert.equal($('result').className, 'notice ok');
    assert.match($('result').textContent, /^Verified: the flash matches the image\nUnplug and replug the card to start it\nWrite /);
    assert.deepEqual(Buffer.from(card.flash.subarray(0, image.length)), Buffer.from(image));
    assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], sn);
    assert.equal($('busy').hidden, true);
    assert.equal(card.badReports, 0);

    // a damaged file is turned down when it is chosen, and the buttons go off again
    const bad = image.slice();
    bad[0x500] ^= 1;
    $('image').files = [{ name: 'bad.bin', arrayBuffer: async () => bad.buffer }];
    await $('image').fire('change');
    assert.match($('image-status').textContent, /^bad\.bin: not a firmware image, or damaged .*the code checksum is wrong$/);
    assert.equal($('flash').disabled, true);
    assert.equal($('verify').disabled, true);

    // nothing on the page shows the serial number
    const shown = [...elements.values()].map((e) => e.textContent).join('\n');
    assert.ok(!shown.includes('31415926') && !/03 ?01 ?04 ?01/.test(shown));
  } finally {
    URL.createObjectURL = createObjectURL;
    delete globalThis.document;
    delete globalThis.window;
  }
});

test('an erased flash: nothing is saved, it is no backup, and the box still lets the card be written', async () => {
  const elements = new Map();
  const element = (id) => {
    if (!html.includes(`id="${id}"`)) throw new Error(`index.html has no #${id}`);
    if (!elements.has(id)) {
      const listeners = {};
      elements.set(id, {
        id, hidden: new RegExp(`id="${id}"[^>]*hidden`).test(html),
        disabled: false, textContent: '', value: '', checked: false, files: [], className: '',
        addEventListener: (type, fn) => { listeners[type] = fn; },
        fire: (type) => listeners[type]?.({}),
        click() { this.clicked = (this.clicked ?? 0) + 1; return listeners.click?.({}); },
      });
    }
    return elements.get(id);
  };
  // What a break right after the erase leaves, after a replug: the ROM loader on an empty flash
  const card = new SimCard({ pid: 0x2130, rom: true });
  card.flash.fill(0xff);
  const hid = { requestDevice: async () => [card.hidDevice()], addEventListener() {} };
  const blobs = [];

  globalThis.document = { getElementById: element };
  globalThis.window = { isSecureContext: true, addEventListener() {}, confirm: () => true };
  Object.defineProperty(globalThis, 'navigator', { value: { hid }, configurable: true });
  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = (blob) => { blobs.push(blob); return `blob:test/${blobs.length}`; };

  try {
    await import('../src/app.js?empty');
    const $ = element;
    await $('connect').click();
    assert.match($('card-status').textContent, /^ROM loader/);
    assert.equal($('board-hint').hidden, true, 'an empty flash gives no hint about the board');
    $('board').value = 'MS2130';
    await $('board').fire('change');
    const image = makeImage(0x2130);
    $('image').files = [{ name: 'new.bin', arrayBuffer: async () => image.buffer.slice(0) }];
    await $('image').fire('change');
    assert.equal($('flash').disabled, true);

    await $('backup').click();
    assert.equal(blobs.length, 0, 'no file was made');
    assert.equal($('backup-link').hidden, true);
    assert.equal($('backup-link').clicked ?? 0, 0, 'no download was started');
    assert.equal($('backup').textContent, 'Back up', 'not "Back up again": there was no backup');
    assert.equal($('backup-status').textContent,
      "The card's flash is empty, so there is nothing to back up and nothing was saved. Tick the box to go on.");
    assert.equal($('result').className, 'notice warn');
    assert.match($('result').textContent, /^The flash reads as empty \(FF everywhere\), so this would not be a backup\. Nothing was saved\./);
    assert.equal($('prog-backup').hidden, true);
    // not a backup: the write is as locked as before
    assert.equal($('flash').disabled, true);
    assert.match($('flash-hint').textContent, /Back up first/);
    assert.equal($('backup-gate').hidden, false);
    assert.ok(card.untouched());

    // the box is the way on, and the write goes through
    $('have-backup').checked = true;
    await $('have-backup').fire('change');
    assert.equal($('flash').disabled, false);
    await $('flash').click();
    assert.match($('result').textContent, /^Verified: the flash matches the image/);
    assert.deepEqual(Buffer.from(card.flash.subarray(0, image.length)), Buffer.from(image));

    // a card with something on it is saved as before, bootable or not
    const half = new SimCard({ pid: 0x2130, rom: true });
    half.flash.fill(0xff);
    half.flash.set([7, 7, 7], 0x4000);
    hid.requestDevice = async () => [half.hidDevice()];
    await $('connect').click();
    assert.equal($('board').value, '', 'the board chosen for the card before is not kept for this one');
    $('board').value = 'MS2130';
    await $('board').fire('change');
    assert.equal($('backup-status').textContent, 'A card in recovery mode has no working firmware to back up. Tick the box to go on.');
    await $('backup').click();
    assert.equal(blobs.length, 1);
    assert.match($('backup-status').textContent, /^Saved as rom-loader-backup-.*not a firmware that can start/);
    assert.equal($('flash').disabled, false, 'a backup that was saved unlocks the write, as before');
  } finally {
    URL.createObjectURL = createObjectURL;
    delete globalThis.document;
    delete globalThis.window;
  }
});

test('a board chosen by hand is dropped with the next card, and said again before a write against the card', async () => {
  const { makePage } = await import('./page.js');
  const { $ } = makePage();
  // A card in recovery mode, for which MS2130 is chosen; then a stock MS2131 is connected
  const rom = new SimCard({ pid: 0x2130, rom: true });
  rom.flash.fill(0xff);
  const card = new SimCard({ pid: 0x2131, kind: 'stock' }).load(makeImage(0x2131, { seed: 7 }));
  const sn = [2, 7, 1, 8, 2, 8, 1, 8];
  card.flash.set(sn, SERIAL_ADDR);
  const hid = { requestDevice: async () => [rom.hidDevice()], addEventListener() {} };
  const confirms = [];
  let answer = false;

  globalThis.document = { getElementById: $ };
  globalThis.window = { isSecureContext: true, addEventListener() {}, confirm: (t) => { confirms.push(t); return answer; } };
  Object.defineProperty(globalThis, 'navigator', { value: { hid }, configurable: true });
  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = () => 'blob:test/1';

  try {
    await import('../src/app.js?board');
    await $('connect').click();
    $('board').value = 'MS2130';
    await $('board').fire('change');
    const image = makeImage(0x2130);
    $('image').files = [{ name: 'for-2130.bin', arrayBuffer: async () => image.buffer.slice(0) }];
    await $('image').fire('change');

    hid.requestDevice = async () => [card.hidDevice()];
    await $('connect').click();
    assert.equal($('card-status').textContent, 'MS2131, running the stock firmware');
    assert.equal($('board').value, '');
    await $('backup').click();
    answer = true;
    await $('flash').click();
    assert.match($('result').textContent, /REFUSED: the image is for the MS2130, the card is an MS2131\. Nothing was written\./);
    assert.ok(card.untouched());
    assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], sn);

    // Chosen again for this card, it is still the person's choice, and the question says what it costs
    $('board').value = 'MS2130';
    await $('board').fire('change');
    answer = false;
    confirms.length = 0;
    await $('flash').click();
    assert.equal(confirms.length, 1);
    assert.match(confirms[0], /Write for-2130\.bin to the MS2130\?/);
    assert.match(confirms[0], /The card says it is an MS2131\. You chose MS2130\. Writing an MS2131 as an MS2130 erases its serial number\./);
    assert.ok(card.untouched(), 'the answer was no');
  } finally {
    URL.createObjectURL = createObjectURL;
    delete globalThis.document;
    delete globalThis.window;
  }
});
