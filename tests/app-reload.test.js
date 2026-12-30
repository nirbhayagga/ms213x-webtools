// SPDX-License-Identifier: MIT
// src/app.js on a simulated navigator.hid: the write that ends in a restart of the card, with and
// without the browser keeping its permission, the restart button, and what the page shows for
// each. Like tests/app.test.js this checks the page's logic and wiring, not a real browser.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SimCard, SimHid, makeImage, SERIAL_ADDR } from './sim.js';
import { makePage } from './page.js';

const NEW = makeImage(0x2131, { withCatch: true, seed: 5 });
const OLD = makeImage(0x2131, { seed: 7 }); // no catch: a release from before the restart feature
const file = (name, bytes) => [{ name, arrayBuffer: async () => bytes.buffer.slice(0) }];

test('write and restart on a simulated card', async () => {
  const page = makePage();
  const $ = page.$;
  const hid = new SimHid({ realTime: true, leaveMs: 20, backMs: 60 });
  const card = new SimCard({ pid: 0x2131, kind: 'open' }).load(OLD);
  const sn = [3, 1, 4, 1, 5, 9, 2, 6];
  card.flash.set(sn, SERIAL_ADDR);
  hid.plug(card, false);

  globalThis.document = { getElementById: $ };
  const confirms = [];
  globalThis.window = { isSecureContext: true, addEventListener() {}, confirm: (t) => { confirms.push(t); return true; } };
  Object.defineProperty(globalThis, 'navigator', { value: { hid }, configurable: true });
  const outcomes = ['restarted', 'replug', 'check', 'refused', 'trouble', 'broken', 'unread', 'mismatch', 'rom'];
  const shownOutcome = () => outcomes.filter((k) => !$(`out-${k}`).hidden);
  const choose = async (name, bytes) => { $('image').files = file(name, bytes); await $('image').fire('change'); };
  const tick = (id, on) => { $(id).checked = on; return $(id).fire('change'); };

  try {
    await import('../src/app.js');
    assert.equal($('step-1').className, 'step is-open is-current');
    assert.equal($('link-firmware').href, 'https://github.com/columna1/open-ms213x');
    assert.equal($('link-project').hidden, false);
    assert.equal($('project-unset').hidden, true);
    assert.match($('page-version').textContent, /^\d+\.\d+\.\d+$/);
    assert.match($('log').textContent, /^[^\n]*  ms213x web tools \d+\.\d+\.\d+\n/, 'the log starts with the version of the page');

    // Connect: the card panel says what it is and that it can restart by itself
    await $('connect').click();
    assert.equal($('card-status').textContent, 'MS2131, running open-ms213x');
    assert.equal($('card-board').textContent, 'MS2131');
    assert.equal($('card-runs').textContent, 'open-ms213x');
    assert.equal($('card-build').textContent, '6bff1cea, commit 412');
    assert.equal($('restart-row').hidden, false);
    assert.equal($('step-1').className, 'step is-done');
    assert.equal($('step-2').className, 'step is-open is-current');
    assert.equal($('step-4').className, 'step is-locked');
    assert.equal(card.reloadOps.length, 0);

    // The backup gate: the box unlocks the write
    await choose('new.bin', NEW);
    assert.equal($('image-start').textContent, 'The card can restart by itself');
    assert.equal($('flash').disabled, true);
    assert.match($('flash-hint').textContent, /Back up first/);
    await tick('have-backup', true);
    assert.equal($('flash').disabled, false);
    assert.equal($('step-4').className, 'step is-open is-current');
    assert.equal($('restart-opt').disabled, false);
    assert.equal($('restart-opt').checked, true);

    // A file for the other board: warned about when it is chosen, refused when written
    await choose('other.bin', makeImage(0x2130));
    assert.match($('image-warn').textContent, /for the MS2130\. The card is an MS2131/);
    await $('flash').click();
    assert.deepEqual(shownOutcome(), ['refused']);
    assert.equal($('out-refused-text').textContent, 'the image is for the MS2130, the card is an MS2131. Nothing was written.');
    assert.match($('step-4').className, /is-problem/);
    assert.ok(card.untouched());

    // An image without the catch: the box is off with the reason, the write ends in the replug line
    await choose('old.bin', OLD);
    assert.equal($('restart-opt').disabled, true);
    assert.equal($('restart-opt').checked, false);
    assert.match($('restart-why').textContent, /before the restart feature/);
    await $('flash').click();
    assert.deepEqual(shownOutcome(), ['replug']);
    assert.deepEqual(card.reloadOps, []);
    // a checked write puts the options away; choosing another file brings them back
    assert.equal($('body-4').hidden, true);
    assert.equal($('flash').disabled, true);
    assert.equal($('flash-hint').textContent, 'old.bin is on the MS2131.');
    assert.equal($('again-row').hidden, false);

    // Write with the restart: the card leaves, comes back, and the page is connected to it again
    await choose('new.bin', NEW);
    assert.deepEqual(shownOutcome(), []);
    assert.equal($('body-4').hidden, false);
    assert.equal($('again-row').hidden, true);
    assert.equal($('flash-hint').textContent, 'Ready to write new.bin to the MS2131.');
    assert.equal($('restart-opt').checked, true);
    card.nextBuild = 0x7c0ffee1; // the new image is another build
    await $('flash').click();
    assert.match($('result').textContent, /^Verified: the flash matches the image\nThe card restarted and runs the new firmware\nWrite /);
    assert.equal($('result').className, 'notice ok');
    assert.deepEqual(shownOutcome(), ['restarted']);
    assert.match($('out-restarted-text').textContent, /It ran build 6bff1cea before and runs build 7c0ffee1 now\./);
    assert.equal($('out-restarted-warn').hidden, true);
    assert.match($('log').textContent, /  Build 6bff1cea -> build 7c0ffee1\n/);
    assert.equal($('card-build').textContent, '7c0ffee1, commit 412');
    assert.equal($('step-5').className, 'step is-done');
    assert.equal($('busy').hidden, true);
    assert.deepEqual(card.reloadOps, [1]);
    assert.equal(card.restarts, 1);
    assert.equal(hid.choosers, 1, 'no second chooser');
    assert.equal($('card-status').textContent, 'MS2131, running open-ms213x');
    assert.equal($('backup').disabled, false, 'connected to the card that came back');
    assert.deepEqual(Buffer.from(card.flash.subarray(0, NEW.length)), Buffer.from(NEW));
    assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], sn);

    // "Write another file": the result goes, steps 3 and 4 are open again with the same file
    assert.equal($('body-4').hidden, true);
    assert.equal($('flash').disabled, true);
    await $('again').click();
    assert.deepEqual(shownOutcome(), []);
    assert.equal($('body-4').hidden, false);
    assert.equal($('body-3').hidden, false);
    assert.equal($('flash').disabled, false);
    assert.equal($('flash').textContent, 'Write firmware');
    assert.equal($('step-4').className, 'step is-open is-current');
    assert.equal($('step-5').className, 'step is-locked');

    // The same file again, with the restart: the card runs the build it ran before, and the page
    // says so instead of "the new firmware"
    await $('flash').click();
    assert.deepEqual(shownOutcome(), ['restarted']);
    assert.equal($('out-restarted-warn').hidden, false);
    assert.match($('out-restarted-warn').textContent, /^The card runs build 7c0ffee1, the same build as before the write\. That is expected if the file is that build\./);
    assert.ok(!$('out-restarted-text').textContent.includes('build'));
    assert.equal($('result').className, 'notice warn');
    assert.match($('result').textContent, /^Verified: the flash matches the image\nThe card restarted, and runs the same build as before the write \(7c0ffee1\)\nWrite /);
    assert.deepEqual(card.reloadOps, [1, 1]);
    assert.equal(card.restarts, 2);
    await $('again').click();
    assert.equal($('out-restarted-warn').hidden, true);

    // The box unticked: written, not restarted
    await tick('restart-opt', false);
    await $('flash').click();
    assert.match($('result').textContent, /^Verified: the flash matches the image\nUnplug and replug the card to start it\nWrite /);
    assert.deepEqual(shownOutcome(), ['replug']);
    assert.deepEqual(card.reloadOps, [1, 1]);
    await tick('restart-opt', true);

    // The restart button: check, go, connected again
    await $('restart').click();
    assert.equal($('restart-result').textContent, 'The card restarted.');
    assert.equal($('restart-result').className, 'msg ok');
    assert.deepEqual(card.reloadOps, [1, 1, 0, 1]);
    assert.equal($('backup').disabled, false);
    assert.equal(hid.choosers, 1);

    // The browser does not keep the permission: nothing comes back within 10 s (this part really
    // waits that long). No error: the page says what should have happened and asks to connect.
    hid.keepsPermission = false;
    await $('again').click();
    await $('flash').click();
    assert.deepEqual(shownOutcome(), ['check']);
    assert.equal($('step-4').className, 'step is-done', 'the write stays done when the card has left');
    assert.equal($('flash-hint').textContent, 'new.bin was written and checked.');
    assert.equal($('again-row').hidden, true);
    assert.match($('result').textContent, /^Verified: the flash matches the image\nThe card should have restarted\./);
    assert.equal($('result').className, 'notice ok');
    assert.equal($('step-5').className, 'step is-done');
    assert.match($('card-status').textContent, /MS2131 should have restarted\. Press Connect/);
    assert.equal($('backup').disabled, true);
    assert.equal($('flash').disabled, true);
    assert.equal($('connect-error').hidden, true);
    assert.equal(card.restarts, 4);
    await $('connect').click();
    assert.equal(hid.choosers, 2);
    assert.equal($('card-status').textContent, 'MS2131, running open-ms213x');
    assert.equal($('have-backup').checked, false, 'a newly connected card needs the backup step again');
    assert.equal($('flash').disabled, true);
    await tick('have-backup', true);
    hid.keepsPermission = true;

    // The chip's loader does not take the image: the card is back as a ROM loader the page may see
    card.returns = 'rom';
    hid.romPermitted = true;
    await $('flash').click();
    assert.deepEqual(shownOutcome(), ['rom']);
    assert.match($('card-status').textContent, /recovery mode/);
    assert.equal($('backup').disabled, true);
    assert.equal($('step-1').className, 'step is-open is-current');
    // ... and the way back: connect it, choose the board, write
    card.returns = 'firmware';
    hid.present.reverse(); // the chooser of the simulation offers the first card
    await $('connect').click();
    assert.match($('card-status').textContent, /^ROM loader/);
    assert.equal($('rom-note').hidden, false);
    assert.equal($('restart-row').hidden, true);
    // The loader cannot say which board this is, but the flash still holds the serial number of an
    // MS2131: a hint, and the board is not chosen for the person
    assert.equal($('board-hint').hidden, false);
    assert.equal($('board-hint-warn').hidden, true);
    assert.equal($('board').value, '');
    assert.equal($('card-board').textContent, 'Unknown. Choose it below.');
    assert.match($('log').textContent, /  The card's flash holds what looks like an MS2131 serial number, so it is likely an MS2131\.\n/);
    const writesBefore = [card.erases, card.writes];
    await tick('have-backup', true);
    assert.equal($('flash').disabled, true);
    assert.match($('flash-hint').textContent, /Choose the board first/);
    // MS2130 chosen against the hint: a warning, and nothing is locked. The file is for the MS2131,
    // so this write is refused by the image check as it always was; the question before it says
    // what the choice would cost
    $('board').value = 'MS2130';
    await $('board').fire('change');
    assert.equal($('board-hint').hidden, true);
    assert.equal($('board-hint-warn').hidden, false);
    assert.equal($('flash').disabled, false);
    confirms.length = 0;
    await $('flash').click();
    assert.match(confirms[0], /^Write new\.bin to the MS2130\?/);
    assert.match(confirms[0], /looks like an MS2131 serial number\. Writing it as an MS2130 erases that number\.$/);
    assert.deepEqual(shownOutcome(), ['refused']);
    assert.deepEqual([card.erases, card.writes], writesBefore);
    assert.equal($('board-hint-warn').hidden, false, 'nothing was erased: the hint still holds');
    $('board').value = 'MS2131';
    await $('board').fire('change');
    assert.equal($('board-hint').hidden, false);
    assert.equal($('board-hint-warn').hidden, true);
    assert.equal($('restart-opt').disabled, true);
    confirms.length = 0;
    await $('flash').click();
    assert.ok(!/serial number/.test(confirms[0]));
    assert.deepEqual(shownOutcome(), ['replug']);
    assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], sn, 'written as an MS2131, the number is kept');
    assert.equal($('board-hint').hidden, true, 'the flash was written: the hint was about what was there before');

    // nothing on the page shows the serial number
    assert.ok(!page.shown().includes('31415926') && !/03 ?01 ?04 ?01/.test(page.shown()));
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
});
