// SPDX-License-Identifier: MIT
//
// ?demo=<state>: the page in one made-up state, for looking at the layout without a card.
// This module imports src/ui.js and nothing else. It never loads src/app.js, src/webhid.js or
// the protocol modules, attaches no button handlers and never touches navigator.hid, so nothing
// in a demo can reach a device. tests/demo.test.js holds it to that.

import { $, render, progress, elapsed, log, lastResult, setup } from './ui.js';

const OPEN = { text: 'MS2131, running open-ms213x', board: 'MS2131', firmware: 'open-ms2130', s: false,
  build: { id: '6bff1cea', count: 412, dirty: false }, canRestart: true };
const OPEN_OLD = { ...OPEN, build: { id: '1f3a9c20', count: 371, dirty: false }, canRestart: false };
const OPEN_2130 = { ...OPEN, text: 'MS2130, running open-ms213x', board: 'MS2130' };
const STOCK = { text: 'MS2131, running the stock firmware', board: 'MS2131', firmware: 'stock', s: false, build: null, canRestart: false };
const ROM = { text: 'ROM loader (MS2130 or MS2131, it cannot tell which)', board: null, firmware: 'rom', s: false, build: null, canRestart: false };
const S = { text: 'MS2130S (not supported here)', board: 'MS2130S', firmware: 'unknown', s: true, build: null, canRestart: false };

const SAVED = { made: true, ticked: false, name: 'ms2131-backup-20260101-120000.bin', bytes: 65536, valid: true };
const NOT_SAVED = { made: false, ticked: false };
// Named as the files of a release are (pinned/, scripts/fetch-firmware.mjs)
const IMAGE = { name: 'open_ms2131-v0.4.0-pre.1.bin', text: 'open_ms2131-v0.4.0-pre.1.bin: 63263 bytes, valid image, for the MS2131.',
  len: 63263, board: 'MS2131', pid: 0x2131, hasCatch: true };
const IMAGE_2130 = { name: 'open_ms2130-v0.3.0.bin', text: 'open_ms2130-v0.3.0.bin: 61040 bytes, valid image, for the MS2130.',
  len: 61040, board: 'MS2130', pid: 0x2130, hasCatch: false };
const TIMES = 'Write 11.1 s, read 17.2 s.';

const CAN = { can: true, want: true, why: null };
const NO_STOCK = { can: false, want: true, why: 'Only a card that runs open-ms213x can restart by itself.' };

// "Card status" and "Settings". The texts are what src/status.js makes for such a card
// (tests/status-page.test.js compares them).
const DIGEST = '2560x1440 at 60 Hz in · YUY2 2560x1440 at 30 fps out · USB 3 · Tear-free latency';
const NO_TOOLS = { ready: false, live: null, error: null, auto: false, noSave: null, settings: null };
const LIVE = {
  input: '2560x1440 at 60 Hz',
  sending: 'Streaming: YUY2 2560x1440 at 30 fps',
  link: 'USB 3 (SuperSpeed)',
  latency: 'Tear-free',
  colour: 'RGB, full range, 8-bit',
  picture: null, // status protocol 22 or later
  hdr: 'Off',
  clocks: 'Memory 210 MHz, USB bus 250 MHz',
  firmware: 'Build 6bff1cea, commit 412, status protocol 20',
};
const setting = (value, saved, same = false, now = null) => ({ shown: true, why: null, value, now, saved, same, note: null });
const SETTINGS = {
  latency: { ...setting('0', 'Card starts with Tear-free (built in)'), extremeWhy: null },
  pillarbox: { ...setting('1', 'Card starts with On', true), nativeWhy: 'Native needs newer firmware on the card.' }, // protocol 20
  firstcopy: setting('1', 'Card starts with On (built in)'),
  hdr: setting('0', 'Card starts with Off (built in)'),
  jack: setting('6', 'Card starts with +6 dB (built in)', false, '+6 dB'),
};
const TOOLS = { summary: DIGEST, settingsSummary: '5 settings, all as the card starts', ready: true, live: LIVE, error: null, auto: false,
  noSave: null, settings: SETTINGS };
const BEFORE = 'The firmware on the card is from before this setting.';

/** What the section shows for a card when a state says nothing else */
function toolsFor(card) {
  const off = (summary) => ({ ...NO_TOOLS, summary, settingsSummary: summary });
  if (!card) return off('Connect a card first.');
  if (card.s) return off("The MS2130S and MS2131S aren't supported here.");
  if (card.firmware === 'rom') return off('The card is in recovery mode: write firmware first.');
  if (card.firmware !== 'open-ms2130') return off('Needs open-ms213x on the card. This card runs the stock firmware.');
  return TOOLS;
}

function view(over) {
  const tools = over.tools ?? toolsFor(over.card ?? null);
  return {
    tools,
    env: { webhid: true, secure: true, demo: true },
    busy: null,
    card: null,
    cardGone: null,
    connectError: null,
    restartNote: null,
    forced: null,
    backup: NOT_SAVED,
    source: 'file',
    hosted: { pending: false, release: null, main: null },
    image: null,
    imageError: null,
    imageNote: null,
    verifyResult: null,
    restart: { can: false, want: true, why: null },
    outcome: null,
    ...over,
    tools,
  };
}

const ready = (over) => view({ card: OPEN, backup: SAVED, image: IMAGE, restart: CAN, ...over });

/** name -> { about, view, after? }. The README lists these. */
export const STATES = {
  start: { about: 'nothing connected', view: view({}) },
  unsupported: { about: 'a browser without WebHID', view: view({ env: { webhid: false, secure: true, demo: true } }) },
  insecure: { about: 'a page that is not served over HTTPS or from localhost', view: view({ env: { webhid: true, secure: false, demo: true } }) },
  'open-failed': {
    about: 'the browser could not open the card (Linux permission help)',
    view: view({ connectError: { linux: true, text: 'The browser could not open the card. On Linux this is normally a missing ' +
      'permission for the hidraw device: a udev rule is needed, see the README. Otherwise another program may be holding it: ' +
      'close OBS, llmon and other programs that use the card, then unplug, replug and connect again. (the browser says: ' +
      'Failed to open the device.)' } }),
    after: () => { $('linux-help').open = true; },
  },
  'connected-open': { about: 'an MS2131 that runs open-ms213x and can restart by itself', view: view({ card: OPEN }) },
  'connected-open-old': { about: 'open-ms213x from before the restart feature', view: view({ card: OPEN_OLD }) },
  'connected-stock': { about: 'an MS2131 with the stock firmware', view: view({ card: STOCK }) },
  'connected-rom': { about: 'a card with no firmware (ROM loader), board not chosen yet', view: view({ card: ROM }) },
  'connected-rom-hint': {
    about: 'a card in recovery mode whose flash holds what looks like an MS2131 serial number, with MS2130 chosen',
    view: view({ card: { ...ROM, looksMs2131: true }, forced: 'MS2130' }),
    after: () => { $('board-details').open = true; },
  },
  'connected-s': { about: 'an MS2130S, which the page refuses', view: view({ card: S }) },
  'backing-up': {
    about: 'a backup being read',
    view: view({ card: STOCK, busy: 'backup' }),
    after: () => { progress('backup', { label: 'Reading page 92 of 256', fraction: 92 / 256 }); elapsed('backup', 21); },
  },
  'backed-up': { about: 'the backup was saved', view: view({ card: OPEN, backup: SAVED }) },
  'backup-empty': { about: 'the flash is erased: nothing to back up, nothing saved', view: view({ card: ROM, forced: 'MS2131', backup: { ...NOT_SAVED, empty: true } }) },
  'image-chosen': { about: 'everything ready to write, restart possible', view: ready({}) },
  'image-release': {
    about: 'the latest release, downloaded and checked',
    view: view({ card: OPEN, backup: NOT_SAVED, restart: CAN, source: 'release',
      hosted: { pending: false, release: 'v0.3.0', main: '9046e9e, 2026-12-25' },
      image: { ...IMAGE, name: 'open_ms2131-v0.3.0.bin', text: 'Latest release v0.3.0: open_ms2131-v0.3.0.bin, 63263 bytes, valid image, for the MS2131.',
        check: 'Passed. The checksum matches the release on GitHub.' } }),
  },
  'image-chosen-stock': {
    about: 'ready to write on stock firmware: a replug will be needed',
    view: ready({ card: STOCK, restart: NO_STOCK }),
  },
  'image-wrong-board': { about: 'a file for the other board, warned about before writing', view: ready({ image: IMAGE_2130, restart: { can: false, want: true, why: 'This firmware file is from before the restart feature, or does not have it.' } }) },
  'image-damaged': {
    about: 'a file that is not a firmware image',
    view: view({ card: OPEN, backup: SAVED, imageError: 'notes.bin: not a firmware image, or damaged (header, length or checksums): it does not start with 3C C3' }),
  },
  'verify-same': {
    about: 'compare: the card holds the file',
    view: ready({ verifyResult: { kind: 'ok', text: 'The card matches open_ms2131-v0.4.0-pre.1.bin.' } }),
  },
  'verify-different': {
    about: 'compare: the card holds something else',
    view: ready({ verifyResult: { kind: 'bad', text: "The card doesn't match open_ms2131-v0.4.0-pre.1.bin. First difference: 0x00030: flash 02, image 12." } }),
  },
  writing: {
    about: 'a write in progress',
    view: ready({ busy: 'write' }),
    after: () => { progress('write', { label: 'Writing page 140 of 248', fraction: 0.02 + (0.38 * 140) / 248 }); elapsed('write', 6); },
  },
  'reading-back': {
    about: 'a write in progress, reading back',
    view: ready({ busy: 'write' }),
    after: () => { progress('write', { label: 'Reading back page 101 of 248', fraction: 0.4 + (0.58 * 101) / 248 }); elapsed('write', 18); },
  },
  restarting: {
    about: 'written and checked, the card is restarting',
    view: ready({ busy: 'restart' }),
    after: () => { progress('write', { label: 'Restarting the card', fraction: null }); elapsed('write', 29); },
  },
  'done-restarted': {
    about: 'success: the card restarted by itself and runs the new firmware',
    view: ready({ outcome: { kind: 'restarted', text: `${TIMES} It ran build 1f3a9c20 before and runs build 6bff1cea now.` } }),
  },
  'done-same-build': {
    about: 'success, but the card runs the same build as before the write',
    view: ready({ outcome: { kind: 'restarted', text: TIMES, warn: 'The card runs build 6bff1cea, the same build as before the write. ' +
      'That is expected if the file is that build. If it should be another one, unplug the card, plug it back in and connect again to check.' } }),
  },
  'done-replug': {
    about: 'success: the card needs a replug',
    view: ready({ card: STOCK, restart: NO_STOCK, outcome: { kind: 'replug', text: 'Write 37.2 s, read 55.0 s.' } }),
  },
  'done-check': {
    about: 'success: the card restarted, but the browser did not show it to the page again',
    view: view({ cardGone: 'The MS2131 should have restarted. Press Connect to check. If it is not listed there, unplug it and plug it back in.', image: IMAGE, outcome: { kind: 'check', text: TIMES } }),
  },
  'restart-rom': {
    about: 'the card restarted into the ROM loader: the chip did not accept the image',
    view: view({ cardGone: 'The card came back in recovery mode. Connect it again to write firmware.', image: IMAGE, outcome: { kind: 'rom' } }),
  },
  refused: {
    about: 'refused before anything was written: the file is for the other board',
    view: ready({ image: IMAGE_2130, restart: { can: false, want: true, why: 'This firmware file is from before the restart feature, or does not have it.' },
      outcome: { kind: 'refused', text: 'the image is for the MS2130, the card is an MS2131. Nothing was written.' } }),
  },
  trouble: {
    about: 'the card did not answer before anything was written',
    view: ready({ outcome: { kind: 'trouble', text: 'Setting up the flash pins failed: The card did not take a command. It may have been ' +
      'unplugged, another program may be using it (close OBS, llmon and other programs that use the card), or the browser may ' +
      'not be allowed to use it.' } }),
  },
  'failed-write': {
    about: 'the write broke off part-way, with the way back',
    view: ready({ card: STOCK, restart: NO_STOCK, outcome: { kind: 'broken', stockSerial: true, text: 'At page 131 of 248: writing failed: The card did not take a command.' } }),
  },
  'failed-readback': {
    about: 'written, but the read-back broke off',
    view: ready({ outcome: { kind: 'unread', text: 'Reading failed: The card did not answer.' } }),
  },
  mismatch: {
    about: 'written, but the card holds something else',
    view: ready({ outcome: { kind: 'mismatch', text: `DIFFERENT at 0x04a10: flash ff, image 3e. ${TIMES}` } }),
  },
  'restart-button': {
    about: 'the "Restart the card" button was used',
    view: view({ card: OPEN, restartNote: { kind: 'ok', text: 'The card restarted.' } }),
  },
  status: {
    about: 'an MS2131 with a picture coming in and a stream running: both sections closed, one line each',
    view: view({ card: OPEN }),
  },
  'status-stock': { about: 'a card on stock firmware: both sections greyed, with the reason', view: view({ card: STOCK }) },
  'status-recovery': { about: 'a card in recovery mode: both sections greyed, with the reason', view: view({ card: ROM }) },
  'status-unread': {
    about: 'connected, nothing read yet: the card is only read once a section is opened',
    view: view({ card: OPEN, tools: { ...NO_TOOLS, ready: true, summary: 'Not read yet. Open this to read the card.',
      settingsSummary: 'Not read yet. Open this to read the card.' } }),
  },
  'status-open': { about: '"Card status" opened: the four lines most people want', view: view({ card: OPEN }), open: ['tools'] },
  'status-more': {
    about: '"Card status" with "More" opened: colour, HDR, clocks, firmware',
    view: view({ card: OPEN }),
    open: ['tools', 'live-more'],
  },
  'status-no-signal': {
    about: 'status: nothing on HDMI IN, no program capturing, refreshing by itself',
    view: view({ card: OPEN, tools: { ...TOOLS, auto: true, summary: 'No signal · Not streaming · USB 3 · Tear-free latency',
      live: { ...LIVE, input: 'No signal', colour: null, sending: 'Not streaming: YUY2 1920x1080 at 60 fps' } } }),
    open: ['tools', 'live-more'],
  },
  'status-ms2130': {
    about: 'an MS2130, both sections opened: no HDR and no 3.5 mm output',
    view: view({ card: OPEN_2130, tools: { ...TOOLS, settingsSummary: '3 settings, all as the card starts', live: { ...LIVE, hdr: null },
      settings: { ...SETTINGS, hdr: { shown: false }, jack: { shown: false } } } }),
    open: ['tools', 'live-more', 'settings'],
  },
  'status-60fps': {
    about: '2560x1440 at 60 fps: the higher clocks such a stream runs at, under "More"',
    view: view({ card: OPEN, tools: { ...TOOLS, summary: '2560x1440 at 60 Hz in · YUY2 2560x1440 at 60 fps out · USB 3 · Tear-free latency',
      live: { ...LIVE, sending: 'Streaming: YUY2 2560x1440 at 60 fps', clocks: 'Memory 273 MHz, USB bus 309 MHz',
        firmware: 'Build 103ff9d4, commit 455, status protocol 21' } } }),
    open: ['tools', 'live-more'],
  },
  'status-native': {
    about: 'status protocol 22: the picture\'s shape set to Native, and where the picture is in the frame',
    view: view({ card: OPEN, tools: { ...TOOLS, summary: '1920x1080 at 60 Hz in · YUY2 2560x1440 at 30 fps out · USB 3 · Tear-free latency',
      settingsSummary: '5 settings. Changed since the card started: Picture shape (Native)',
      live: { ...LIVE, input: '1920x1080 at 60 Hz', picture: '1920x1080, in the top-left corner, 1:1 (not scaled)',
        firmware: 'Build c0ffee22, commit 530, status protocol 22' },
      settings: { ...SETTINGS, pillarbox: { ...setting('2', 'Card starts with On (built in)'), nativeWhy: null } } } }),
    open: ['tools', 'live-more', 'settings'],
  },
  'status-slower': {
    about: 'the card sends fewer frames than the program asked for',
    view: view({ card: OPEN, tools: { ...TOOLS, live: { ...LIVE, sending: 'Streaming: YUY2 2560x1440 at 30 fps (60 asked for)',
      firmware: 'Build 103ff9d4, commit 455, status protocol 21' } } }),
    open: ['tools'],
  },
  'status-newer-firmware': {
    about: 'firmware newer than this page: a value it has no name for is shown as its number',
    view: view({ card: OPEN, tools: { ...TOOLS,
      live: { ...LIVE, clocks: 'Memory value 5, USB bus value 3', firmware: 'Build 9a41c7e2, commit 502, status protocol 24' } } }),
    open: ['tools', 'live-more'],
  },
  'status-failed': {
    about: 'the card did not answer when its status was read',
    view: view({ card: OPEN, tools: { ...NO_TOOLS, ready: true, summary: "Couldn't read the card.", settingsSummary: "Couldn't read the card.",
      error: "Couldn't read the card: The card did not answer within 2 s." } }),
    open: ['tools'],
  },
  'settings-open': { about: '"Settings" opened: one row each, with what the card starts with', view: view({ card: OPEN }), open: ['settings'] },
  'settings-extreme': {
    about: 'latency set to Extreme, before the card was restarted for its memory test',
    view: view({ card: OPEN, tools: { ...TOOLS, summary: DIGEST.replace('Tear-free', 'Extreme'),
      settingsSummary: '5 settings. Changed since the card started: Latency (Extreme)', live: { ...LIVE, latency: 'Extreme' },
      settings: { ...SETTINGS, latency: { ...setting('2', 'Card starts with Tear-free (built in)'), extremeWhy: null,
        note: { kind: 'info', text: 'The fast memory clock is only used after a test when the card starts. Save Extreme as the default, ' +
          'then restart the card.' } } } } }),
    open: ['settings'],
  },
  'settings-old-firmware': {
    about: 'older open-ms213x: Extreme cannot be chosen, and a setting it lacks is off with the reason',
    view: view({ card: OPEN_OLD, tools: { ...TOOLS, settingsSummary: '3 settings, all as the card starts',
      live: { ...LIVE, clocks: null, firmware: 'Build 1f3a9c20, commit 371, status protocol 14' },
      settings: { ...SETTINGS, latency: { ...SETTINGS.latency, extremeWhy: 'Extreme needs newer firmware on the card.' },
        firstcopy: { shown: true, why: BEFORE, note: null },
        jack: { shown: true, why: 'This card has no 3.5 mm output that the firmware can set.', note: null } } } }),
    open: ['tools', 'live-more', 'settings'],
  },
  'settings-no-store': {
    about: 'a card whose flash is too small to save settings',
    view: view({ card: OPEN, tools: { ...TOOLS, noSave: "This card can't save settings: its flash is too small." } }),
    open: ['settings'],
  },
  'setting-changing': { about: 'a setting is being changed: everything waits', view: view({ card: OPEN, busy: 'setting' }), open: ['settings'] },
  'setting-saved': {
    about: 'a setting was saved as the card\'s default',
    view: view({ card: OPEN, tools: { ...TOOLS, summary: DIGEST.replace('Tear-free', 'Low'), live: { ...LIVE, latency: 'Low' },
      settings: { ...SETTINGS, latency: { ...setting('1', 'Card starts with Low', true), extremeWhy: null,
        note: { kind: 'ok', text: 'Saved: the card starts with Low.' } } } } }),
    open: ['settings'],
  },
  'setting-refused': {
    about: 'the card did not take a setting, and one could not be saved',
    view: view({ card: OPEN, tools: { ...TOOLS, settingsSummary: '5 settings. Changed since the card started: 3.5 mm level (-20 dB)',
      settings: { ...SETTINGS,
        hdr: { ...setting('0', 'Card starts with Off (built in)'), note: { kind: 'warn', text: "The card didn't take it. It is still set to Off." } },
        jack: { ...setting('-20', 'Card starts with +6 dB (built in)', false, '-20 dB'),
          note: { kind: 'bad', text: "Not saved. The card couldn't write the setting to its flash." } } } } }),
    open: ['settings'],
  },
};

/** Show one state. An unknown name shows the start state and lists the names in the log. */
export function show(name) {
  setup();
  const state = STATES[name] ?? STATES.start;
  $('have-backup').checked = !!state.view.backup.ticked;
  render(state.view);
  // "Card status", its "More" and "Settings" are closed unless the state is about what is inside
  for (const id of ['tools', 'live-more', 'settings']) $(id).open = !!state.open?.includes(id);
  state.after?.();
  const names = Object.keys(STATES).join(', ');
  if (!STATES[name]) lastResult('warn', `No demo state "${name}". The states are: ${names}`);
  else {
    log(`Demo state "${name}": ${state.about}`);
    log(`All states: ${names}`);
  }
}
