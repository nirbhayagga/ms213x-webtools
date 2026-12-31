// SPDX-License-Identifier: MIT
// src/app.js on a simulated navigator.hid: the "Status and settings" section. What it shows for
// each kind of card, that its reads never share the card with anything else, the slow refresh,
// and the settings: live and saved, refused, failed. As tests/app.test.js, this checks the
// page's logic and wiring, not a real browser.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SimCard, SimHid, makeImage, SERIAL_ADDR } from './sim.js';
import { makePage } from './page.js';
import { identify, WebHidTransport } from '../src/webhid.js';
import { jackLevel, readLive, statusLines } from '../src/status.js';

const IMAGE = makeImage(0x2131, { withCatch: true, seed: 5 });
const NAMES = ['latency', 'pillarbox', 'firstcopy', 'hdr', 'jack'];

test('status and settings on simulated cards', async () => {
  const page = makePage();
  const $ = page.$;
  const hid = new SimHid({ realTime: true, leaveMs: 20, backMs: 60 });
  const card = new SimCard({ pid: 0x2131, kind: 'open', proto: 20, signal: { w: 2560, h: 1440, hz: 60, colour: 0, rgbFull: true, bits: 8 },
    stream: { on: true, frame: 15, fps: 30 } }).load(IMAGE);
  const sn = [3, 1, 4, 1, 5, 9, 2, 6];
  card.flash.set(sn, SERIAL_ADDR);
  hid.plug(card, false);

  // The page's timers: the slow refresh is caught here and run by hand, the clock of an
  // operation (every 500 ms) is left alone
  const timers = [];
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms) => {
    if (ms === 500) return realSet(fn, ms);
    const t = { fn, ms, cleared: false, unref() {} };
    timers.push(t);
    return t;
  };
  globalThis.clearInterval = (t) => {
    if (timers.includes(t)) t.cleared = true;
    else realClear(t);
  };
  const running = () => timers.filter((t) => !t.cleared);

  const confirms = [];
  let agree = true;
  const blobs = [];
  const document = { getElementById: $, hidden: false };
  globalThis.document = document;
  globalThis.window = { isSecureContext: true, addEventListener() {}, confirm: (t) => { confirms.push(t); return agree; } };
  Object.defineProperty(globalThis, 'navigator', { value: { hid }, configurable: true });
  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = (blob) => { blobs.push(blob); return `blob:test/${blobs.length}`; };

  const change = (name, value) => { $(`set-${name}`).value = String(value); return $(`set-${name}`).fire('change'); };
  const openIt = (id) => { $(id).open = true; return $(id).fire('toggle'); };
  const closeIt = (id) => { $(id).open = false; return $(id).fire('toggle'); };
  const shownRows = () => NAMES.filter((n) => !$(`row-${n}`).hidden);
  const sets = (c) => c.configOps.filter(([, set]) => set);
  const connectTo = async (c) => {
    hid.present = hid.present.filter((e) => e.card !== c);
    hid.present.unshift({ card: c, device: c.hidDevice(), permitted: false }); // the chooser offers the first
    c.bus = hid;
    await $('connect').click();
  };

  try {
    await import('../src/app.js');

    // Nothing connected
    assert.equal($('tools-status').textContent, 'Connect a card first.');
    assert.equal($('settings-status').textContent, 'Connect a card first.');
    assert.equal($('tools-body').hidden, true);
    assert.equal(running().length, 0);

    // ---- An MS2131 with status protocol 20 ----
    await $('connect').click();
    assert.equal($('card-status').textContent, 'MS2131, running open-ms213x');
    // both sections are closed: connecting read what the card is (pages 4 and 11) and no more
    assert.ok(!$('tools').open && !$('settings').open);
    assert.deepEqual([...card.pagesRead].sort((a, b) => a - b), [4, 11]);
    assert.equal(card.configOps.length, 0);
    assert.equal($('tools-status').textContent, 'Not read yet. Open this to read the card.');
    assert.equal($('settings-status').textContent, 'Not read yet. Open this to read the card.');
    assert.equal($('live-facts').hidden, true);
    assert.equal($('settings-box').hidden, true);
    // "Refresh" and the slow refresh do nothing while it is closed
    let quiet = card.statusReads;
    await $('refresh').click();
    assert.equal(card.statusReads, quiet);
    // opening "Card status" reads it, once, and not the settings
    await openIt('tools');
    assert.deepEqual([...card.pagesRead].sort((a, b) => a - b), [0, 1, 3, 4, 8, 9, 11, 13, 15, 16]);
    assert.equal(card.statusReads, quiet + 9);
    assert.deepEqual(card.configOps, [[0x07, 0, 0]], 'HDR for the status lines, and nothing else');
    assert.equal($('settings-box').hidden, true);
    assert.equal($('settings-status').textContent, 'Not read yet. Open this to read the card.');
    assert.equal($('tools-status').textContent, '2560x1440 at 60 Hz in · YUY2 2560x1440 at 30 fps out · USB 3 · Tear-free latency');
    // opening "Settings" reads the settings
    await openIt('settings');
    assert.equal($('settings-status').textContent, '5 settings, all as the card starts');
    assert.equal($('tools-body').hidden, false);
    assert.equal($('live-facts').hidden, false);
    assert.equal($('live-input').textContent, '2560x1440 at 60 Hz');
    assert.equal($('live-colour').textContent, 'RGB, full range, 8-bit');
    assert.equal($('live-sending').textContent, 'Streaming: YUY2 2560x1440 at 30 fps');
    assert.equal($('live-link').textContent, 'USB 3 (SuperSpeed)');
    assert.equal($('live-latency').textContent, 'Tear-free');
    assert.equal($('live-clocks-row').hidden, false);
    assert.equal($('live-clocks').textContent, 'Memory 210 MHz, USB bus 250 MHz');
    assert.equal($('live-firmware').textContent, 'Build 6bff1cea, commit 412, status protocol 20');
    assert.equal($('live-hdr-row').hidden, false);
    assert.equal($('live-hdr').textContent, 'Off');
    assert.equal($('live-error').hidden, true);
    assert.equal($('settings-box').hidden, false);
    assert.deepEqual(shownRows(), NAMES);
    for (const name of NAMES) {
      assert.equal($(`set-${name}`).disabled, false, name);
      assert.equal($(`save-${name}`).disabled, false, name);
      assert.equal($(`save-${name}`).hidden, false, name);
      // the one value this firmware lacks is off with its reason: Native needs protocol 22
      assert.equal($(`why-${name}`).hidden, name !== 'pillarbox', name);
      assert.equal($(`note-${name}`).hidden, true, name);
      assert.match($(`saved-${name}`).textContent, /^Card starts with .* \(built in\)$/, name);
    }
    assert.equal($('why-pillarbox').textContent, 'Native needs newer firmware on the card.');
    assert.equal($('shape-native').disabled, true);
    assert.deepEqual(NAMES.map((n) => $(`set-${n}`).value), ['0', '1', '1', '0', '6']);
    assert.equal($('now-jack').textContent, '+6 dB');
    assert.deepEqual(NAMES.filter((n) => !$(`now-${n}`).hidden), ['jack']);
    assert.equal($('lat-extreme').disabled, false);
    assert.equal(sets(card).length, 0, 'connecting and reading set nothing');
    assert.equal(card.unanswered, 0);
    // the demo shows the same words for such a card
    const { STATES } = await import('../src/demo.js');
    const demo = STATES.status.view.tools;
    for (const line of ['input', 'sending', 'link', 'latency', 'colour', 'hdr', 'clocks', 'firmware']) {
      assert.equal(demo.live[line], $(`live-${line}`).textContent, line);
    }
    assert.equal(demo.summary, $('tools-status').textContent);
    assert.equal(demo.settingsSummary, $('settings-status').textContent);
    for (const name of NAMES.filter((n) => n !== 'pillarbox')) { // the demo has that one saved
      assert.equal(demo.settings[name].saved, $(`saved-${name}`).textContent, name);
      assert.equal(demo.settings[name].value, $(`set-${name}`).value, name);
    }

    // ---- Refresh ----
    card.signal = null;
    card.stream = { ...card.stream, on: false, frame: 1, fps: 60 };
    let reads = card.statusReads;
    await $('refresh').click();
    assert.ok(card.statusReads > reads);
    assert.equal($('live-input').textContent, 'No signal');
    assert.equal($('live-sending').textContent, 'Not streaming: YUY2 1920x1080 at 60 fps');

    // ---- The slow refresh: not faster than once a second, and only while it is wanted ----
    assert.equal($('auto-refresh').checked, false, 'off until asked for');
    assert.equal(running().length, 0);
    $('auto-refresh').checked = true;
    await $('auto-refresh').fire('change');
    assert.equal(running().length, 1);
    assert.ok(running()[0].ms >= 1000, `every ${running()[0].ms} ms`);
    const tick = () => Promise.all(running().map((t) => t.fn()));
    card.signal = { w: 1920, h: 1080, hz: 50, colour: 1 };
    reads = card.statusReads;
    let asked = card.configOps.length;
    await tick();
    assert.equal($('live-input').textContent, '1920x1080 at 50 Hz');
    assert.equal($('live-colour').textContent, 'YCbCr 4:2:2, 8-bit');
    assert.match($('tools-status').textContent, /^1920x1080 at 50 Hz in · Not streaming · /);
    assert.ok(card.statusReads > reads);
    assert.equal(card.configOps.length, asked, 'the slow refresh reads the status pages only');
    // two ticks at once do not make two reads at once
    await Promise.all([tick(), tick(), $('refresh').click()]);
    assert.equal(card.unanswered, 0);
    // nobody can see the page: no reads
    document.hidden = true;
    reads = card.statusReads;
    await tick();
    assert.equal(card.statusReads, reads);
    document.hidden = false;
    // "Card status" closed: the slow refresh waits, "Refresh" does nothing, the line keeps the last read
    await closeIt('tools');
    const line = $('tools-status').textContent;
    card.signal = { w: 1280, h: 720, hz: 60, colour: 0, rgbFull: true };
    reads = card.statusReads;
    asked = card.configOps.length;
    await tick();
    await tick();
    assert.equal(card.statusReads, reads, 'no status read while it is closed');
    assert.equal(running().length, 1, 'waiting, not stopped');
    assert.equal($('tools-status').textContent, line);
    // with "Settings" still open, "Refresh" (a key press can reach it) reads the settings and no status page
    await $('refresh').click();
    assert.equal(card.statusReads, reads + 1, 'page 12 only: whether settings can be saved');
    assert.ok(card.configOps.length > asked);
    assert.equal($('tools-status').textContent, line);
    await closeIt('settings');
    reads = card.statusReads;
    asked = card.configOps.length;
    await tick();
    await $('refresh').click();
    assert.equal(card.statusReads, reads);
    assert.equal(card.configOps.length, asked, 'both closed: the card is left alone');
    // opening it again reads once, and the slow refresh goes on
    await openIt('tools');
    assert.equal(card.statusReads, reads + 9, 'one read of the nine pages');
    assert.equal($('live-input').textContent, '1280x720 at 60 Hz');
    assert.match($('tools-status').textContent, /^1280x720 at 60 Hz in · /);
    reads = card.statusReads;
    await tick();
    assert.equal(card.statusReads, reads + 9);
    await openIt('settings');
    card.signal = { w: 1920, h: 1080, hz: 50, colour: 1 };
    await $('refresh').click();

    // ---- Paused during a backup, a compare and a write; and a read in flight ends first ----
    const before = card.flash.slice(0, 0x10000);
    reads = card.statusReads;
    let op = $('backup').click();
    assert.equal($('refresh').disabled, true);
    for (let i = 0; i < 40; i++) {
      await null;
      await tick();
      await $('refresh').click();
    }
    assert.equal($('connect').disabled, true, 'the backup was still running through all of that');
    await op;
    assert.equal(card.statusReads, reads, 'no status read while the backup ran');
    assert.equal(card.unanswered, 0);
    assert.deepEqual(Buffer.from(await blobs.at(-1).arrayBuffer()), Buffer.from(before));
    // the other way round: the backup is asked for while a read is in flight
    for (let turn = 0; turn < 4; turn++) {
      const read = turn % 2 ? tick() : $('refresh').click();
      for (let i = 0; i < turn; i++) await null;
      op = $('backup').click();
      await Promise.all([read, op]);
      assert.equal(card.unanswered, 0, `turn ${turn}`);
      assert.deepEqual(Buffer.from(await blobs.at(-1).arrayBuffer()), Buffer.from(before), `turn ${turn}`);
      assert.equal($('result').className, 'notice ok');
    }
    assert.equal(running().length, 1, 'the slow refresh is still on after the backups');

    $('image').files = [{ name: 'new.bin', arrayBuffer: async () => IMAGE.buffer.slice(0) }];
    await $('image').fire('change');
    reads = card.statusReads;
    op = $('verify').click();
    await null;
    await tick();
    assert.equal($('connect').disabled, true);
    await op;
    assert.equal(card.statusReads, reads, 'no status read while the compare ran');
    assert.match($('verify-result').textContent, /^The card matches new\.bin\./);

    // a write with the restart: nothing is read while it runs, and afterwards the section shows
    // what the card that came back says
    $('restart-opt').checked = false;
    await $('restart-opt').fire('change');
    reads = card.statusReads;
    op = $('flash').click();
    for (let i = 0; i < 40; i++) {
      await null;
      await tick();
    }
    assert.equal($('connect').disabled, true, 'the write was still running through all of that');
    await op;
    assert.equal(card.statusReads, reads, 'no status read while the write ran');
    assert.equal(card.unanswered, 0);
    assert.equal($('out-replug').hidden, false);
    assert.deepEqual(Buffer.from(card.flash.subarray(0, IMAGE.length)), Buffer.from(IMAGE));
    assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], sn);

    // ---- Settings: live at once, saved separately ----
    await change('latency', 1);
    assert.deepEqual(sets(card), [[0x01, 1, 1]]);
    assert.equal(card.cfg[0x01], 1);
    assert.equal($('saved-latency').textContent, 'Card starts with Tear-free (built in)');
    assert.equal($('save-latency').hidden, false);
    assert.equal($('live-latency').textContent, 'Low');
    assert.match($('tools-status').textContent, /· Low latency$/);
    assert.equal($('settings-status').textContent, '5 settings. Changed since the card started: Latency (Low)');
    assert.equal($('set-latency').value, '1');
    assert.equal($('note-latency').hidden, true);
    assert.deepEqual(card.saved, {});
    await $('save-latency').click();
    assert.deepEqual(card.saved, { 0x01: 1 });
    assert.equal($('saved-latency').textContent, 'Saved as default');
    assert.equal($('save-latency').hidden, true, 'nothing left to save');
    assert.equal($('settings-status').textContent, '5 settings, all as the card starts');
    assert.equal($('note-latency').className, 'msg ok');
    assert.equal($('note-latency').textContent, 'Saved: the card starts with Low.');
    // the live value moves on, the saved one stays where it is
    await change('latency', 0);
    assert.equal($('set-latency').value, '0');
    assert.equal($('saved-latency').textContent, 'Card starts with Low');
    assert.equal($('save-latency').hidden, false);
    assert.equal($('live-latency').textContent, 'Tear-free');
    assert.deepEqual(card.saved, { 0x01: 1 });
    assert.equal($('note-latency').hidden, true, 'the note of the save before is gone');

    await change('pillarbox', 0);
    assert.equal(card.cfg[0x02], 0);
    assert.equal($('set-pillarbox').value, '0');
    await change('firstcopy', 0);
    assert.equal(card.cfg[0x06], 0);
    assert.equal($('set-firstcopy').value, '0');
    await change('hdr', 1);
    assert.equal(card.cfg[0x07], 1);
    assert.equal($('set-hdr').value, '1');
    assert.equal($('live-hdr').textContent, 'On');
    await $('save-hdr').click();
    assert.equal($('saved-hdr').textContent, 'Saved as default');
    assert.equal($('saved-pillarbox').textContent, 'Card starts with On (built in)');

    // the 3.5 mm output: the slider is in dB, its far left is mute
    await change('jack', -20);
    assert.equal(card.cfg[0x08], 0x65);
    assert.equal($('now-jack').textContent, '-20 dB');
    assert.equal($('set-jack').value, '-20');
    await $('save-jack').click();
    assert.equal(card.saved[0x08], 0x65);
    assert.equal($('saved-jack').textContent, 'Saved as default');
    await change('jack', 3);
    assert.equal(card.cfg[0x08], 0x7c);
    assert.equal($('now-jack').textContent, '+3 dB');
    await change('jack', -74);
    assert.equal(card.cfg[0x08], 0);
    assert.equal($('now-jack').textContent, 'Muted');
    assert.equal($('set-jack').value, '-74');
    assert.equal($('saved-jack').textContent, 'Card starts with -20 dB');
    // the typed field next to it: empty while muted, sets the same value, refuses what is no whole dB in range
    const type = (text) => { $('num-jack').value = text; return $('num-jack').fire('change'); };
    assert.equal($('num-jack').value, '');
    await type('-12');
    assert.equal(card.cfg[0x08], jackLevel(-12));
    assert.equal($('now-jack').textContent, '-12 dB');
    assert.equal($('set-jack').value, '-12');
    assert.equal($('num-jack').value, '-12');
    for (const bad of ['7', '-74', '1.5', 'loud', '']) {
      await type(bad);
      assert.equal(card.cfg[0x08], jackLevel(-12), bad);
      assert.equal($('num-jack').value, '-12', bad);
    }

    // ---- Extreme: only after the warning ----
    agree = false;
    confirms.length = 0; // the write asked too
    const before2 = card.configOps.length;
    await change('latency', 2);
    assert.equal(confirms.length, 1);
    assert.match(confirms[0], /^Extreme overclocks the card/);
    assert.match(confirms[0], /set Latency to Low here and save it/);
    assert.equal(card.configOps.length, before2, 'not agreed: nothing was sent');
    assert.equal($('set-latency').value, '0', 'the control is back on what the card has');
    agree = true;
    await change('latency', 2);
    assert.equal(confirms.length, 2);
    assert.equal(card.cfg[0x01], 2);
    assert.equal($('live-latency').textContent, 'Extreme');
    assert.match($('tools-status').textContent, /· Extreme latency$/);
    assert.equal($('set-latency').value, '2');
    assert.equal($('saved-latency').textContent, 'Card starts with Low');
    assert.equal($('note-latency').className, 'msg info');
    assert.match($('note-latency').textContent, /Save Extreme as the default, then restart the card/);
    assert.match(page.html, /id="extreme-warn"[^>]*>Extreme overclocks the card\./);
    card.sdramTest = 0xc0; // tested at boot and passed: nothing more to say
    await $('refresh').click();
    assert.equal($('note-latency').hidden, true);
    await change('latency', 1);
    assert.equal(confirms.length, 2, 'no question for the other values');

    // ---- A change the card turns down, a save that fails, a report that does not get through ----
    card.stuck = [0x07];
    await change('hdr', 0);
    assert.equal($('note-hdr').className, 'msg warn');
    assert.equal($('note-hdr').textContent, "The card didn't take it. It is still set to On.");
    assert.equal($('set-hdr').value, '1', 'the control shows what the card really has');
    card.stuck = [];
    card.saveResult = 2;
    await $('save-pillarbox').click();
    assert.equal($('note-pillarbox').className, 'msg bad');
    assert.equal($('note-pillarbox').textContent, "Not saved. The card couldn't write the setting to its flash.");
    assert.equal($('saved-pillarbox').textContent, 'Card starts with On (built in)');
    card.saveResult = 0;
    const setReport = card.setReport.bind(card);
    card.setReport = (wire) => {
      if (wire.at(-8) === 0xa2 && wire.at(-6) === 1) {
        card.setReport = setReport;
        const e = new Error('Failed to write the feature report.');
        e.name = 'NotAllowedError';
        throw e;
      }
      return setReport(wire);
    };
    await change('firstcopy', 1);
    assert.equal(card.cfg[0x06], 0);
    assert.equal($('note-firstcopy').className, 'msg bad');
    assert.match($('note-firstcopy').textContent, /^The card didn't take it: The card did not take a command\./);
    assert.equal($('set-firstcopy').value, '0', 'read again: still off');
    // while a change is on its way, nothing else starts and the slow refresh waits
    reads = card.statusReads;
    op = change('firstcopy', 1);
    assert.equal($('set-latency').disabled, true);
    assert.equal($('backup').disabled, true);
    assert.equal($('refresh').disabled, true);
    await Promise.all([tick(), $('refresh').click(), $('backup').click(), change('latency', 0), op]);
    assert.equal(card.unanswered, 0);
    assert.equal(card.cfg[0x06], 1);
    assert.equal(card.cfg[0x01], 1, 'the second change was not taken while the first ran');
    assert.equal($('set-latency').disabled, false);
    // a change that is asked for while a read is in flight waits for it
    for (let turn = 0; turn < 4; turn++) {
      const read = turn % 2 ? tick() : $('refresh').click();
      for (let i = 0; i < turn; i++) await null;
      await Promise.all([read, change('pillarbox', turn % 2)]);
      assert.equal(card.unanswered, 0, `turn ${turn}`);
      assert.equal(card.cfg[0x02], turn % 2, `turn ${turn}`);
      assert.equal($('note-pillarbox').hidden, true, `turn ${turn}`);
    }
    // only the keys of the five settings, live or saved, were ever sent, and no page with the
    // flash's unique ID was ever read
    const allowed = [0x01, 0x02, 0x06, 0x07, 0x08].flatMap((k) => [k, k | 0x80]);
    assert.ok(card.configOps.every(([key]) => allowed.includes(key)));
    assert.ok(![5, 6, 10].some((p) => card.pagesRead.has(p)));

    // ---- The "Restart" button: live settings are gone afterwards, as after a replug ----
    reads = card.statusReads;
    op = $('restart').click();
    await tick();
    await op;
    assert.equal($('restart-result').textContent, 'The card restarted.');
    // and with a read in flight when it is pressed: another report before the card's answer is
    // read would call the restart off
    for (let turn = 0; turn < 3; turn++) {
      const read = $('refresh').click();
      for (let i = 0; i < turn; i++) await null;
      await Promise.all([read, $('restart').click()]);
      assert.equal($('restart-result').textContent, 'The card restarted.', `turn ${turn}`);
      assert.equal(card.unanswered, 0, `turn ${turn}`);
    }
    assert.equal(card.restarts, 4);
    assert.equal($('tools-body').hidden, false);
    assert.equal($('live-facts').hidden, false, 'read again from the card that came back');
    assert.equal($('live-firmware').textContent, 'Build 6bff1cea, commit 412, status protocol 20');
    assert.equal(card.unanswered, 0);

    // ---- The card leaves: the slow refresh stops ----
    assert.equal(running().length, 1);
    const device = hid.present.find((e) => e.card === card).device;
    for (const fn of [...hid.listeners.disconnect]) fn({ type: 'disconnect', device });
    assert.equal(running().length, 0, 'stopped');
    assert.equal($('tools-status').textContent, 'Connect a card first.');
    assert.equal($('tools-body').hidden, true);
    assert.equal($('auto-refresh').checked, false);
    reads = card.statusReads;
    await $('refresh').click();
    for (const t of timers) await t.fn();
    assert.equal(card.statusReads, reads);
    // connected again with the box still wanted: it runs again
    await connectTo(card);
    assert.equal(running().length, 1);
    assert.equal($('auto-refresh').checked, true);
    $('auto-refresh').checked = false;
    await $('auto-refresh').fire('change');
    assert.equal(running().length, 0);

    // ---- A card that stops answering: said so, and not asked again and again ----
    $('auto-refresh').checked = true;
    await $('auto-refresh').fire('change');
    card.unplugged = true;
    await tick();
    assert.equal($('live-error').hidden, false);
    assert.match($('live-error').textContent, /^Couldn't read the card: /);
    assert.equal(running().length, 0);
    assert.equal($('auto-refresh').checked, false);
    card.unplugged = false;
    await $('refresh').click();
    assert.equal($('live-error').hidden, true);

    // ---- An MS2130 with status protocol 18: no HDR, no jack, no Extreme ----
    const small = new SimCard({ pid: 0x2130, kind: 'open', proto: 18 }).load(makeImage(0x2130, { seed: 3 }));
    await connectTo(small);
    assert.equal($('card-status').textContent, 'MS2130, running open-ms213x');
    assert.deepEqual(shownRows(), ['latency', 'pillarbox', 'firstcopy']);
    assert.equal($('row-hdr').hidden, true);
    assert.equal($('row-jack').hidden, true);
    assert.equal($('live-hdr-row').hidden, true);
    assert.equal($('live-clocks').textContent, 'Memory 210 MHz');
    assert.equal($('live-firmware').textContent, 'Build 6bff1cea, commit 412, status protocol 18');
    assert.equal($('lat-extreme').disabled, true);
    assert.equal($('why-latency').hidden, false);
    assert.equal($('why-latency').textContent, 'Extreme needs newer firmware on the card.');
    assert.equal($('set-latency').disabled, false, 'the other two values are there');
    // asked for all the same (a control that was not off in time): nothing is sent
    const n = confirms.length;
    await change('latency', 2);
    await change('hdr', 1);
    await change('jack', -20);
    await $('save-hdr').click();
    await $('save-jack').click();
    assert.equal(confirms.length, n);
    assert.equal(sets(small).length, 0);
    assert.ok(small.configOps.every(([key]) => [0x01, 0x02, 0x06, 0x81, 0x82, 0x86].includes(key)));
    assert.equal($('set-latency').value, '0');
    assert.equal(small.cfg[0x01], 0);
    await change('latency', 1);
    assert.deepEqual(sets(small), [[0x01, 1, 1]]);
    assert.equal($('set-latency').value, '1');

    // ---- A card that cannot save: the save buttons are off with the reason ----
    const noStore = new SimCard({ pid: 0x2131, kind: 'open', proto: 19, store: 0, codec: false });
    await connectTo(noStore);
    assert.equal($('settings-nosave').textContent, "This card can't save settings: its flash is too small.");
    for (const name of ['latency', 'pillarbox', 'firstcopy', 'hdr']) assert.equal($(`save-${name}`).disabled, true, name);
    assert.equal($('set-hdr').disabled, false);
    // ... and an MS2131 without the jack codec: the row is there, off, with the reason
    assert.equal($('row-jack').hidden, false);
    assert.equal($('set-jack').disabled, true);
    assert.equal($('save-jack').disabled, true);
    assert.equal($('why-jack').hidden, false);
    assert.equal($('why-jack').textContent, 'This card has no 3.5 mm output that the firmware can set.');
    assert.equal($('now-jack').hidden, true);
    assert.equal($('settings-status').textContent, '4 settings, all as the card starts');
    await change('jack', -20);
    await $('save-latency').click();
    assert.equal(sets(noStore).length, 0);

    // ---- Status protocol 21: 2560x1440 at 60 fps, and the clocks it runs at ----
    const fast = new SimCard({ pid: 0x2130, kind: 'open', proto: 21, signal: { w: 2560, h: 1440, hz: 60, colour: 0, rgbFull: true },
      stream: { on: true, frame: 15, fps: 60 } });
    await connectTo(fast);
    assert.equal($('live-sending').textContent, 'Streaming: YUY2 2560x1440 at 60 fps');
    assert.equal($('tools-status').textContent, '2560x1440 at 60 Hz in · YUY2 2560x1440 at 60 fps out · USB 3 · Tear-free latency');
    assert.equal(STATES['status-60fps'].view.tools.summary, $('tools-status').textContent);
    // the card sends half of what the program asked for: the rate it really sends, and what was asked
    fast.stream = { ...fast.stream, sent: 30 };
    await $('refresh').click();
    assert.equal($('live-sending').textContent, 'Streaming: YUY2 2560x1440 at 30 fps (60 asked for)');
    assert.equal(STATES['status-slower'].view.tools.live.sending, $('live-sending').textContent);
    assert.match($('tools-status').textContent, /· YUY2 2560x1440 at 30 fps out ·/);
    fast.stream = { ...fast.stream, sent: undefined };
    await $('refresh').click();
    assert.equal($('live-clocks').textContent, 'Memory 273 MHz, USB bus 309 MHz');
    assert.equal($('live-latency').textContent, 'Tear-free', 'these clocks are not a latency setting');
    assert.equal($('live-firmware').textContent, 'Build 6bff1cea, commit 412, status protocol 21');
    assert.equal($('lat-extreme').disabled, false);
    assert.equal($('note-latency').hidden, true);
    fast.stream = { ...fast.stream, fps: 30 };
    await $('refresh').click();
    assert.equal($('live-clocks').textContent, 'Memory 210 MHz, USB bus 250 MHz');
    assert.deepEqual(STATES['status-60fps'].view.tools.live.clocks, 'Memory 273 MHz, USB bus 309 MHz');

    // ---- Status protocol 22: the native layout, and where the picture is in the frame ----
    assert.equal($('shape-native').disabled, true, 'not on protocol 21');
    assert.equal($('why-pillarbox').hidden, false);
    assert.equal($('why-pillarbox').textContent, 'Native needs newer firmware on the card.');
    assert.equal($('live-picture-row').hidden, true);
    assert.ok(!fast.pagesRead.has(18));
    await change('pillarbox', 2); // the stand-in lets a choice through an option that is off
    assert.equal(fast.cfg[0x02], 1);
    assert.deepEqual(sets(fast), []);
    assert.equal($('set-pillarbox').value, '1', 'the control is back on what the card has');
    assert.equal($('note-pillarbox').textContent, 'Not changed. Native needs newer firmware on the card.');
    const p22 = new SimCard({ pid: 0x2130, kind: 'open', proto: 22, signal: { w: 1920, h: 1080, hz: 60, colour: 0, rgbFull: true },
      stream: { on: true, frame: 15, fps: 30 } });
    await connectTo(p22);
    assert.equal($('live-firmware').textContent, 'Build 6bff1cea, commit 412, status protocol 22');
    assert.ok(p22.pagesRead.has(18));
    assert.equal($('shape-native').disabled, false);
    assert.equal($('why-pillarbox').hidden, true);
    assert.equal($('live-picture-row').hidden, false);
    assert.equal($('live-picture').textContent, '1920x1080, centred, scaled');
    assert.equal($('set-pillarbox').value, '1');
    await change('pillarbox', 2);
    assert.equal(p22.cfg[0x02], 2);
    assert.deepEqual(sets(p22), [[0x02, 1, 2]]);
    assert.equal($('set-pillarbox').value, '2');
    assert.equal($('now-pillarbox').hidden, true, 'the list has an entry for it');
    assert.equal($('note-pillarbox').hidden, true);
    assert.equal($('live-picture').textContent, '1920x1080, in the top-left corner, 1:1 (not scaled)');
    assert.equal($('settings-status').textContent, '3 settings. Changed since the card started: Picture shape (Native)');
    assert.equal($('live-picture').textContent, STATES['status-native'].view.tools.live.picture);
    await $('save-pillarbox').click();
    assert.equal(p22.saved[0x02], 2);
    assert.equal($('note-pillarbox').textContent, 'Saved: the card starts with Native.');
    assert.equal($('saved-pillarbox').textContent, 'Saved as default');
    assert.equal(p22.unanswered, 0);

    // ---- Firmware newer than this page: values without a name are shown as numbers ----
    const newer = new SimCard({ pid: 0x2131, kind: 'open', proto: 24, cfg: { 0x01: 3 }, sdramClock: 5, usbClock: 3,
      stream: { on: true, frame: 15, fps: 60 } });
    await connectTo(newer);
    assert.equal($('live-clocks').textContent, 'Memory value 5, USB bus value 3');
    assert.equal($('live-sending').textContent, 'Streaming: YUY2 2560x1440 at 60 fps');
    assert.equal($('live-firmware').textContent, 'Build 6bff1cea, commit 412, status protocol 24');
    assert.equal(STATES['status-newer-firmware'].view.tools.live.firmware.slice(-18), 'status protocol 24', 'above what the page knows');
    assert.equal($('now-latency').hidden, false, 'a value the list has no entry for is said in words');
    assert.equal($('now-latency').textContent, 'value 3');
    assert.equal($('lat-extreme').disabled, false);
    // what the page says matches what the protocol module makes of the same card
    const probe = newer.hidDevice();
    await probe.open();
    const lines = statusLines(await readLive(new WebHidTransport(probe, identify(probe).shape)));
    assert.equal($('live-input').textContent, lines.input);
    assert.equal($('live-clocks').textContent, lines.clocks);

    // ---- Stock firmware, recovery mode and an MS2130S: greyed, the reason, and nothing asked ----
    // Everything a person could reach in the two sections, by mouse or keyboard
    const poke = async (c) => {
      const before = [c.statusReads, c.configOps.length];
      for (const id of ['tools', 'settings']) { await closeIt(id); await openIt(id); }
      await $('refresh').click();
      $('auto-refresh').checked = true;
      await $('auto-refresh').fire('change');
      assert.equal(running().length, 0, 'no slow refresh for such a card');
      for (const t of timers) await t.fn();
      for (const name of NAMES) {
        await change(name, 1);
        await $(`save-${name}`).click();
      }
      assert.deepEqual([c.statusReads, c.configOps.length], before, 'nothing was sent for the sections');
      assert.equal(c.unanswered, 0);
    };
    const unavailable = (reason) => {
      assert.equal($('tools-status').textContent, reason);
      assert.equal($('settings-status').textContent, reason);
      assert.equal($('tools').className, 'tool is-off');
      assert.equal($('settings').className, 'tool is-off');
      // open or not, there is nothing inside
      assert.equal($('tools-body').hidden, true);
      assert.equal($('settings-box').hidden, true);
      assert.equal($('refresh').disabled, true);
      assert.equal($('auto-refresh').disabled, true);
      assert.equal($('auto-refresh').checked, false);
    };
    assert.equal($('tools').className, 'tool', 'not greyed for a card that has them');
    const stock = new SimCard({ pid: 0x2131, kind: 'stock' }).load(IMAGE);
    await connectTo(stock);
    assert.equal($('card-status').textContent, 'MS2131, running the stock firmware');
    unavailable('Needs open-ms213x on the card. This card runs the stock firmware.');
    await poke(stock);
    unavailable('Needs open-ms213x on the card. This card runs the stock firmware.');
    assert.equal(stock.configOps.length, 0);
    assert.equal(stock.statusReads, 0);
    assert.ok(stock.untouched());

    const rom = new SimCard({ rom: true });
    await connectTo(rom);
    assert.match($('card-status').textContent, /^ROM loader/);
    unavailable('The card is in recovery mode: write firmware first.');
    await poke(rom);
    assert.equal(rom.configOps.length, 0);
    assert.equal(rom.statusReads, 0);
    assert.ok(rom.untouched());

    const s = new SimCard({ pid: 0x2132, kind: 'stock' });
    await connectTo(s);
    unavailable("The MS2130S and MS2131S aren't supported here.");
    await poke(s);
    assert.equal(s.configOps.length, 0);

    // the card leaves: greyed again
    const gone = hid.present.find((e) => e.card === s).device;
    for (const fn of [...hid.listeners.disconnect]) fn({ type: 'disconnect', device: gone });
    unavailable('Connect a card first.');

    // nothing on the page shows the serial number
    assert.ok(!page.shown().includes('31415926') && !/03 ?01 ?04 ?01/.test(page.shown()));
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
    URL.createObjectURL = createObjectURL;
    delete globalThis.document;
    delete globalThis.window;
  }
});
