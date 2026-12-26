// SPDX-License-Identifier: MIT
// src/ui.js on its own: what step 2, 4 and 5 show after a write that failed, after one that was
// checked, and for a card in recovery mode. The views are the demo's, changed where needed.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makePage } from './page.js';

const page = makePage();
const $ = page.$;
globalThis.document = { getElementById: $ };
const { render } = await import('../src/ui.js');
const { STATES } = await import('../src/demo.js');
const view = (name, over = {}) => ({ ...STATES[name].view, ...over });

test('after a write that failed, step 4 says so instead of "Ready to write"', () => {
  const lines = {
    'failed-write': 'The write was interrupted. The card may have no working firmware now.',
    'failed-readback': "Written, but the page couldn't read it back to check.",
    mismatch: "The write failed: the card doesn't match the file.",
    trouble: "Couldn't talk to the card. Nothing was written.",
    refused: 'Refused. Nothing was written.',
  };
  for (const [name, line] of Object.entries(lines)) {
    render(view(name));
    assert.equal($('flash-hint').textContent, line, name);
    assert.equal($('step-4').className, 'step is-open is-current is-problem', name);
    assert.equal($('state-4').textContent, 'Needs attention', name);
    // the way to try again is still there, and it is still the red button
    assert.equal($('body-4').hidden, false, name);
    assert.equal($('flash').disabled, false, name);
    assert.equal($('flash').textContent, 'Write again', name);
    assert.equal($('again-row').hidden, true, name);
  }
  assert.match(page.html.match(/<button id="flash"[^>]*>/)[0], /class="danger"/);
  assert.equal([...page.html.matchAll(/class="danger"/g)].length, 1, 'the only red button');
  // while the next try runs, the line is about that one
  render(view('failed-write', { outcome: null, busy: 'write' }));
  assert.match($('flash-hint').textContent, /^Writing open-ms2130-ms2131\.bin to the MS2131\.$/);
  // the card has left: what to do first comes first, the box with the way back stays
  render(view('failed-write', { card: null }));
  assert.equal($('flash-hint').textContent, 'Connect a card first.');
  assert.equal($('out-broken').hidden, false);
  render(view('restart-rom'));
  assert.equal($('flash-hint').textContent, 'Connect a card first.');
  assert.equal($('out-rom').hidden, false);
  // without a failure nothing changed
  render(view('image-chosen'));
  assert.equal($('flash-hint').textContent, 'Ready to write open-ms2130-ms2131.bin to the MS2131.');
  assert.equal($('flash').textContent, 'Write firmware');
});

test('after a write that was checked, the write options are put away', () => {
  for (const name of ['done-restarted', 'done-replug']) {
    render(view(name));
    assert.equal($('body-4').hidden, true, name);
    assert.equal($('flash').disabled, true, name);
    assert.equal($('flash-hint').textContent, 'open-ms2130-ms2131.bin is on the MS2131.', name);
    assert.equal($('step-4').className, 'step is-done', name);
    assert.equal($('step-5').className, 'step is-done', name);
    assert.equal($('done-hint').hidden, true, name);
    // the one way on from here, and not a red one
    assert.equal($('again-row').hidden, false, name);
    assert.equal($('again').disabled, false, name);
    assert.match(page.html.match(/<button id="again"[^>]*>/)[0], /class="quiet"/);
  }
  assert.equal($('out-replug').hidden, false);
  // the card left with the restart: the write is still done, and there is nothing to write to
  render(view('done-check'));
  assert.equal($('body-4').hidden, true);
  assert.equal($('flash-hint').textContent, 'open-ms2130-ms2131.bin was written and checked.');
  assert.equal($('step-4').className, 'step is-done');
  assert.equal($('state-4').textContent, 'Done');
  assert.equal($('step-1').className, 'step is-open is-current');
  assert.equal($('again-row').hidden, true);
  // before a write, and while the card restarts after one, the options and the progress are there
  render(view('image-chosen'));
  assert.equal($('body-4').hidden, false);
  assert.equal($('again-row').hidden, true);
  render(view('restarting'));
  assert.equal($('body-4').hidden, false);
  // something else running: no second thing to start
  render(view('done-restarted', { busy: 'verify' }));
  assert.equal($('again').disabled, true);
});

test('a card in recovery mode is not pushed to back up', () => {
  const why = 'A card in recovery mode has no working firmware to back up. Tick the box to go on.';
  // board not chosen yet: step 1 is the current one
  render(view('connected-rom'));
  assert.equal($('step-1').className, 'step is-open is-current');
  assert.equal($('backup').className, 'quiet');
  assert.equal($('backup-status').textContent, why);
  // board chosen: step 2 is the current one, and the box is the way on, not the button
  render(view('connected-rom', { forced: 'MS2131' }));
  assert.equal($('step-2').className, 'step is-open is-current');
  assert.equal($('backup').className, 'quiet');
  assert.equal($('backup').disabled, false, 'still possible');
  assert.equal($('backup-status').textContent, why);
  assert.equal($('backup-intro').hidden, true, '"so you can always go back" is not true here');
  assert.equal($('backup-gate').hidden, false);
  assert.match($('backup-hint').textContent, /^Only saves what's left on the card\./);
  render(view('connected-rom', { forced: 'MS2131', backup: { made: false, ticked: true } }));
  assert.equal($('backup-status').textContent, 'Skipped.');
  assert.equal($('step-3').className, 'step is-open is-current');
  // a card with firmware: as before
  for (const name of ['connected-stock', 'connected-open']) {
    render(view(name));
    assert.equal($('backup').className, 'primary', name);
    assert.equal($('backup-intro').hidden, false, name);
    assert.equal($('backup-status').textContent, 'Not backed up yet.', name);
  }
});
