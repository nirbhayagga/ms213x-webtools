// SPDX-License-Identifier: MIT
// src/ui.js on its own: what step 2, 4 and 5 show after a write that failed, after one that was
// checked, and for a card in recovery mode; the board hint there, an empty flash, the same build
// after a restart, and the page's version. The views are the demo's, changed where needed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { makePage } from './page.js';

const page = makePage();
const $ = page.$;
globalThis.document = { getElementById: $ };
const { render, setup } = await import('../src/ui.js');
const { VERSION } = await import('../src/version.js');
const { STATES } = await import('../src/demo.js');
const view = (name, over = {}) => ({ ...STATES[name].view, ...over });

test('step 3 names the main choice after what it is: latest, tested, or a tested pre-release', () => {
  const hosted = (over) => ({ hosted: { pending: false, release: 'v0.3.0', main: '9046e9e, 2026-12-25', ...over } });
  const base = Object.keys(STATES)[0];
  render(view(base, hosted({})));
  assert.equal($('title-main').textContent, 'Latest main build');
  assert.equal($('hint-main').textContent, 'Newest fixes, less tested.');
  render(view(base, hosted({ mainPinned: true })));
  assert.equal($('title-main').textContent, 'Tested main build');
  assert.equal($('hint-main').textContent, 'Newer than the release, and tried on real MS2130 and MS2131 cards before it was put here. Not an official release.');
  render(view(base, hosted({ main: 'v0.4.0-pre.1, 2026-12-28', mainPinned: true, mainPreRelease: true })));
  assert.equal($('title-main').textContent, 'Tested pre-release');
  assert.equal($('tag-main').textContent, 'v0.4.0-pre.1, 2026-12-28');
  assert.equal($('hint-main').textContent, 'A pre-release of open-ms213x, newer than the release, and tried on real MS2130 and MS2131 cards before it was put here. Not a final release.');
  // a pre-release is only ever a pinned build
  render(view(base, hosted({ mainPreRelease: true })));
  assert.equal($('title-main').textContent, 'Latest main build');
});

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
  assert.match($('flash-hint').textContent, /^Writing open_ms2131-v0\.4\.0-pre\.1\.bin to the MS2131\.$/);
  // the card has left: what to do first comes first, the box with the way back stays
  render(view('failed-write', { card: null }));
  assert.equal($('flash-hint').textContent, 'Connect a card first.');
  assert.equal($('out-broken').hidden, false);
  render(view('restart-rom'));
  assert.equal($('flash-hint').textContent, 'Connect a card first.');
  assert.equal($('out-rom').hidden, false);
  // without a failure nothing changed
  render(view('image-chosen'));
  assert.equal($('flash-hint').textContent, 'Ready to write open_ms2131-v0.4.0-pre.1.bin to the MS2131.');
  assert.equal($('flash').textContent, 'Write firmware');
});

test('after a write that was checked, the write options are put away', () => {
  for (const name of ['done-restarted', 'done-replug']) {
    render(view(name));
    assert.equal($('body-4').hidden, true, name);
    assert.equal($('flash').disabled, true, name);
    assert.equal($('flash-hint').textContent, 'open_ms2131-v0.4.0-pre.1.bin is on the MS2131.', name);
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
  assert.equal($('flash-hint').textContent, 'open_ms2131-v0.4.0-pre.1.bin was written and checked.');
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

test('a flash that reads as empty is no backup: step 2 says so and the write stays locked until the box is ticked', () => {
  const empty = "The card's flash is empty, so there is nothing to back up and nothing was saved.";
  render(view('backup-empty', { image: STATES['image-chosen'].view.image }));
  assert.equal($('backup-status').textContent, `${empty} Tick the box to go on.`);
  assert.equal($('backup-link').hidden, true, 'no file to save');
  assert.equal($('backup').textContent, 'Back up');
  assert.equal($('backup-gate').hidden, false);
  assert.equal($('step-2').className, 'step is-open is-current');
  assert.equal($('flash').disabled, true);
  assert.equal($('flash-hint').textContent, 'Back up first (step 2), or tick the box there.');
  // the box is the way on, as for any card without something to back up
  render(view('backup-empty', { image: STATES['image-chosen'].view.image, backup: { made: false, ticked: true, empty: true } }));
  assert.equal($('backup-status').textContent, empty);
  assert.equal($('step-2').className, 'step is-done');
  assert.equal($('flash').disabled, false);
  // a backup that was saved before stays what it was
  render(view('backed-up', { backup: { ...STATES['backed-up'].view.backup, empty: true } }));
  assert.match($('backup-status').textContent, /^Saved as ms2131-backup-/);
  assert.equal($('backup-link').hidden, false);
});

test('recovery mode: a flash that looks like an MS2131 gives a hint, and a warning when MS2130 is chosen', () => {
  const rom = STATES['connected-rom'].view.card;
  const shown = () => [$('board-hint').hidden, $('board-hint-warn').hidden];
  // no hint without the look, or when it found nothing
  render(view('connected-rom'));
  assert.deepEqual(shown(), [true, true]);
  render(view('connected-rom', { card: { ...rom, looksMs2131: false }, forced: 'MS2130' }));
  assert.deepEqual(shown(), [true, true]);
  // the hint, and the board is still not chosen for the person
  render(view('connected-rom', { card: { ...rom, looksMs2131: true } }));
  assert.deepEqual(shown(), [false, true]);
  assert.equal($('card-board').textContent, 'Unknown. Choose it below.');
  assert.equal($('step-1').className, 'step is-open is-current');
  render(view('connected-rom', { card: { ...rom, looksMs2131: true }, forced: 'MS2131' }));
  assert.deepEqual(shown(), [false, true]);
  // MS2130 chosen against the hint: a warning, and nothing is locked by it
  render(view('connected-rom-hint', { image: STATES['image-wrong-board'].view.image, backup: { made: false, ticked: true } }));
  assert.deepEqual(shown(), [true, false]);
  assert.equal($('card-board').textContent, 'MS2130 (your choice)');
  assert.equal($('board').disabled, false);
  assert.equal($('flash').disabled, false, 'a hint never blocks the write');
  // the texts say what is at stake, and never a number
  const hint = page.html.match(/<p id="board-hint"[^>]*>([\s\S]*?)<\/p>/)[1].replace(/\s+/g, ' ');
  const warn = page.html.match(/<p id="board-hint-warn"[^>]*>([\s\S]*?)<\/p>/)[1].replace(/\s+/g, ' ');
  assert.equal(hint, "This card's flash holds what looks like an MS2131 serial number, so it is likely an MS2131.");
  assert.match(warn, /Writing it as an MS2130 would erase that serial number\./);
  // only in recovery mode: a card that runs firmware says what it is
  render(view('connected-open', { card: { ...STATES['connected-open'].view.card, looksMs2131: true }, forced: 'MS2130' }));
  assert.deepEqual(shown(), [true, true]);
});

test('after a restart the page says when the card runs the same build as before', () => {
  render(view('done-restarted'));
  assert.equal($('out-restarted').hidden, false);
  assert.equal($('out-restarted-warn').hidden, true);
  assert.match($('out-restarted-text').textContent, /It ran build 1f3a9c20 before and runs build 6bff1cea now\.$/);
  render(view('done-same-build'));
  assert.equal($('out-restarted').hidden, false);
  assert.equal($('out-restarted-warn').hidden, false);
  assert.match($('out-restarted-warn').textContent, /^The card runs build 6bff1cea, the same build as before the write\./);
  assert.equal($('step-5').className, 'step is-done', 'still a write that was checked');
  // gone again with the next state
  render(view('done-replug'));
  assert.equal($('out-restarted-warn').hidden, true);
});

test('an MS2130S is named without a firmware: the page cannot tell which one it runs', () => {
  render(view('connected-s'));
  assert.equal($('card-status').textContent, 'MS2130S (not supported here)');
  assert.equal($('s-note').hidden, false);
  assert.equal($('card-panel').hidden, true);
  assert.equal($('backup').disabled, true);
  assert.equal($('tools-status').textContent, "The MS2130S and MS2131S aren't supported here.");
});

test('the footer and the log say which version of the page this is', () => {
  $('log').textContent = '';
  setup();
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal($('page-version').textContent, VERSION);
  assert.match($('log').textContent, new RegExp(`^\\S+.*  ms213x web tools ${VERSION.replace(/\./g, '\\.')}\\n$`));
  assert.equal($('link-project').href, 'https://github.com/nirbhayagga/ms213x-webtools');
  assert.ok(!page.html.includes('not published yet'));
});

test('card status and settings: two sections that open', () => {
  const names = ['latency', 'pillarbox', 'firstcopy', 'hdr', 'jack'];
  const rows = () => names.filter((n) => !$(`row-${n}`).hidden);
  // both are <details>, closed in the page as it is delivered, and "More" inside the first too
  for (const id of ['tools', 'live-more', 'settings']) {
    const tag = page.html.match(new RegExp(`<details id="${id}"[^>]*>`))[0];
    assert.ok(!/\bopen\b/.test(tag), `${id} is closed at first`);
  }
  assert.ok(!/(tools|settings|live-more)'\)\.open/.test(readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8')), 'rendering opens and closes neither');
  // no card, and cards that have neither: one line each, nothing inside
  for (const [name, line] of [['start', 'Connect a card first.'], ['connected-stock', 'Needs open-ms213x on the card. This card runs the stock firmware.'],
    ['status-stock', 'Needs open-ms213x on the card. This card runs the stock firmware.'], ['connected-rom', 'The card is in recovery mode: write firmware first.'], ['status-recovery', 'The card is in recovery mode: write firmware first.'],
    ['connected-s', "The MS2130S and MS2131S aren't supported here."]]) {
    render(view(name));
    assert.equal($('tools-status').textContent, line, name);
    assert.equal($('settings-status').textContent, line, name);
    assert.equal($('tools-body').hidden, true, name);
    assert.equal($('settings-box').hidden, true, name);
    assert.equal($('tools').className, 'tool is-off', name);
    assert.equal($('settings').className, 'tool is-off', name);
    assert.equal($('refresh').disabled, true, name);
    assert.equal($('auto-refresh').disabled, true, name);
    assert.equal($('auto-refresh').checked, false, name);
  }
  // connected, nothing read: both lines say so
  // greyed in the page as it is delivered too, and a click on a greyed one opens nothing
  assert.match(page.html, /<details id="tools" class="tool is-off">/);
  assert.match(page.html, /<details id="settings" class="tool is-off">/);
  assert.match(readFileSync(new URL('../style.css', import.meta.url), 'utf8'), /details\.tool\.is-off > summary \{[^}]*pointer-events: none/);
  assert.match(page.html, /<title>ms213x web tools<\/title>/);
  assert.match(page.html, /<h1>ms213x web tools<\/h1>/);
  // right under the name, not only in the footer: whose page this is not
  assert.match(page.html, /<h1>ms213x web tools<\/h1>\s*<p class="unofficial">Tools for capture cards[^<]*<a id="link-firmware-top">open-ms213x<\/a> firmware\.\s*A separate project, linked from the firmware's README\.<\/p>/);
  assert.match(page.html, /maintained here, not by open-ms213x/);
  assert.doesNotMatch(page.html, /open-ms2130 web tools/);
  assert.ok(!/web flasher/i.test(page.html));
  render(view('status-unread'));
  assert.equal($('tools').className, 'tool');
  assert.equal($('settings').className, 'tool');
  assert.equal($('tools-status').textContent, 'Not read yet. Open this to read the card.');
  assert.equal($('settings-status').textContent, 'Not read yet. Open this to read the card.');
  assert.equal($('live-facts').hidden, true);
  assert.equal($('live-more').hidden, true);
  assert.equal($('settings-box').hidden, true);
  // an MS2131: the line that is there while it is closed, four lines inside, the rest under "More"
  render(view('status'));
  assert.equal($('tools-status').textContent, '2560x1440 at 60 Hz in · YUY2 2560x1440 at 30 fps out · USB 3 · Tear-free latency');
  assert.equal($('settings-status').textContent, '5 settings, all as the card starts');
  assert.equal($('tools-body').hidden, false);
  assert.equal($('live-input').textContent, '2560x1440 at 60 Hz');
  assert.equal($('live-sending').textContent, 'Streaming: YUY2 2560x1440 at 30 fps');
  assert.equal($('live-link').textContent, 'USB 3 (SuperSpeed)');
  assert.equal($('live-latency').textContent, 'Tear-free');
  const first = page.html.slice(page.html.indexOf('id="live-facts"'), page.html.indexOf('id="live-more"'));
  assert.deepEqual([...first.matchAll(/<dd id="live-([a-z]+)"/g)].map((m) => m[1]), ['input', 'sending', 'link', 'latency']);
  const more = page.html.slice(page.html.indexOf('id="live-more"'), page.html.indexOf('id="refresh"'));
  assert.deepEqual([...more.matchAll(/<dd id="live-([a-z]+)"/g)].map((m) => m[1]), ['colour', 'picture', 'hdr', 'clocks', 'firmware']);
  assert.equal($('live-picture-row').hidden, true, 'no such line before status protocol 22');
  assert.equal($('live-colour').textContent, 'RGB, full range, 8-bit');
  assert.equal($('live-hdr-row').hidden, false);
  assert.equal($('live-clocks').textContent, 'Memory 210 MHz, USB bus 250 MHz');
  assert.equal($('live-firmware').textContent, 'Build 6bff1cea, commit 412, status protocol 20');
  // the settings: one row each; the control has the live value, next to it what the card starts with
  assert.deepEqual(rows(), names);
  assert.equal($('set-latency').value, '0');
  assert.equal($('saved-latency').textContent, 'Card starts with Tear-free (built in)');
  assert.equal($('save-latency').hidden, false);
  assert.equal($('saved-pillarbox').textContent, 'Saved as default');
  assert.equal($('save-pillarbox').hidden, true, 'nothing to save');
  assert.equal($('save-pillarbox').disabled, true);
  assert.equal($('set-jack').value, '6');
  assert.equal($('now-jack').hidden, false, 'a slider needs its value in words');
  assert.equal($('now-jack').textContent, '+6 dB');
  assert.equal($('now-latency').hidden, true);
  assert.equal($('lat-extreme').disabled, false);
  assert.equal($('refresh').disabled, false);
  for (const name of names) {
    assert.equal($(`set-${name}`).disabled, false, name);
    // the demo's card has status protocol 20: Native is off, and the row says why
    assert.equal($(`why-${name}`).hidden, name !== 'pillarbox', name);
    assert.equal($(`note-${name}`).hidden, true, name);
  }
  assert.equal($('why-pillarbox').textContent, 'Native needs newer firmware on the card.');
  assert.equal($('shape-native').disabled, true);
  render(view('status-native'));
  assert.equal($('shape-native').disabled, false);
  assert.equal($('why-pillarbox').hidden, true);
  assert.equal($('set-pillarbox').value, '2');
  assert.equal($('live-picture-row').hidden, false);
  assert.equal($('live-picture').textContent, '1920x1080, in the top-left corner, 1:1 (not scaled)');
  assert.match(page.html, /<option id="shape-native" value="2">Native \(1:1\)<\/option>/);
  render(view('status'));
  // the warning about Extreme is on the page itself, in the row, not behind "What is this?"
  assert.match(page.html, /<option id="lat-extreme" value="2">Extreme \(overclocks\)<\/option>/);
  assert.equal($('extreme-warn').hidden, false);
  const latency = page.html.slice(page.html.indexOf('id="row-latency"'), page.html.indexOf('id="row-pillarbox"'));
  assert.ok(latency.indexOf('id="extreme-warn"') < latency.indexOf('<details'), 'before the part that opens');
  assert.match(latency, /id="extreme-warn"[^>]*>Extreme overclocks the card\./);
  assert.match(latency, /memory and USB clocks further\s+above what they were made for/);
  // the explanations are behind a disclosure in each row
  assert.equal([...page.html.matchAll(/<summary>What is this\?<\/summary>/g)].length, 5);
  // an MS2130 has no HDR and no jack: not there at all
  render(view('status-ms2130'));
  assert.deepEqual(rows(), ['latency', 'pillarbox', 'firstcopy']);
  assert.equal($('live-hdr-row').hidden, true);
  assert.equal($('settings-status').textContent, '3 settings, all as the card starts');
  // Extreme is shown as Extreme, with what is still to do
  render(view('settings-extreme'));
  assert.match($('tools-status').textContent, /· Extreme latency$/);
  assert.equal($('live-latency').textContent, 'Extreme');
  assert.equal($('set-latency').value, '2');
  assert.equal($('note-latency').className, 'msg info');
  assert.equal($('settings-status').textContent, '5 settings. Changed since the card started: Latency (Extreme)');
  // older firmware: what it lacks is off, with one line that says why
  render(view('settings-old-firmware'));
  assert.equal($('lat-extreme').disabled, true);
  assert.equal($('extreme-warn').hidden, true);
  assert.equal($('why-latency').textContent, 'Extreme needs newer firmware on the card.');
  assert.equal($('set-latency').disabled, false);
  assert.equal($('set-firstcopy').disabled, true);
  assert.equal($('save-firstcopy').hidden, true);
  assert.equal($('saved-firstcopy').hidden, true);
  assert.equal($('why-firstcopy').hidden, false);
  assert.equal($('why-firstcopy').textContent, 'The firmware on the card is from before this setting.');
  assert.equal($('set-jack').disabled, true);
  assert.equal($('now-jack').hidden, true);
  assert.equal($('live-clocks-row').hidden, true);
  // newer firmware: a value without a name is a number; protocol 21: the clocks of 60 fps
  render(view('status-newer-firmware'));
  assert.equal($('live-clocks').textContent, 'Memory value 5, USB bus value 3');
  render(view('status-60fps'));
  assert.equal($('live-clocks').textContent, 'Memory 273 MHz, USB bus 309 MHz');
  assert.equal($('live-sending').textContent, 'Streaming: YUY2 2560x1440 at 60 fps');
  render(view('status-slower'));
  assert.equal($('live-sending').textContent, 'Streaming: YUY2 2560x1440 at 30 fps (60 asked for)');
  // the read failed: said so, and "Refresh" is there to try again
  render(view('status-failed'));
  assert.equal($('tools-status').textContent, "Couldn't read the card.");
  assert.equal($('tools-body').hidden, false);
  assert.equal($('live-facts').hidden, true);
  assert.equal($('live-more').hidden, true);
  assert.equal($('settings-box').hidden, true);
  assert.equal($('live-error').hidden, false);
  assert.equal($('refresh').disabled, false);
  // nowhere to save: no save buttons, and the section says why
  render(view('settings-no-store'));
  assert.match($('settings-nosave').textContent, /can't save settings/);
  for (const name of names) {
    assert.equal($(`save-${name}`).hidden, true, name);
    assert.equal($(`save-${name}`).disabled, true, name);
    assert.equal($(`set-${name}`).disabled, false, name);
  }
  // results of a change
  render(view('setting-saved'));
  assert.equal($('note-latency').className, 'msg ok');
  assert.equal($('saved-latency').textContent, 'Saved as default');
  render(view('setting-refused'));
  assert.equal($('note-hdr').className, 'msg warn');
  assert.equal($('note-jack').className, 'msg bad');
  assert.equal($('set-jack').value, '-20');
  assert.equal($('now-jack').textContent, '-20 dB');
  assert.equal($('note-latency').hidden, true);
  // while anything runs, nothing here can be started
  for (const busy of ['setting', 'backup', 'verify', 'write', 'restart']) {
    render(view('status', { busy }));
    assert.equal($('refresh').disabled, true, busy);
    for (const name of names) {
      assert.equal($(`set-${name}`).disabled, true, `${busy} ${name}`);
      assert.equal($(`save-${name}`).disabled, true, `${busy} ${name}`);
    }
  }
  render(view('status-no-signal'));
  assert.equal($('auto-refresh').checked, true);
  assert.equal($('live-input').textContent, 'No signal');
  assert.equal($('live-colour-row').hidden, true);
  assert.equal($('tools-status').textContent, 'No signal · Not streaming · USB 3 · Tear-free latency');
});

test('the demo opens the sections a state is about, and only those', async () => {
  const { show } = await import('../src/demo.js');
  const open = () => ['tools', 'live-more', 'settings'].filter((id) => $(id).open);
  show('status-open');
  assert.deepEqual(open(), ['tools']);
  show('status-more');
  assert.deepEqual(open(), ['tools', 'live-more']);
  show('settings-open');
  assert.deepEqual(open(), ['settings']);
  for (const name of ['status', 'status-unread', 'connected-open', 'start', 'writing']) {
    show(name);
    assert.deepEqual(open(), [], name);
  }
  for (const name of Object.keys(STATES).filter((n) => /^settings?-/.test(n))) {
    show(name);
    assert.ok($('settings').open, name);
  }
});
