// SPDX-License-Identifier: MIT
//
// ?demo=<state>: the page in one made-up state, for looking at the layout without a card.
// This module imports src/ui.js and nothing else. It never loads src/app.js, src/webhid.js or
// the protocol modules, attaches no button handlers and never touches navigator.hid, so nothing
// in a demo can reach a device. tests/demo.test.js holds it to that.

import { $, render, progress, elapsed, log, lastResult, setup } from './ui.js';

const OPEN = { text: 'MS2131, running open-ms2130', board: 'MS2131', firmware: 'open-ms2130', s: false,
  build: { id: '6bff1cea', count: 412, dirty: false }, canRestart: true };
const OPEN_OLD = { ...OPEN, build: { id: '1f3a9c20', count: 371, dirty: false }, canRestart: false };
const STOCK = { text: 'MS2131, running the stock firmware', board: 'MS2131', firmware: 'stock', s: false, build: null, canRestart: false };
const ROM = { text: 'ROM loader (MS2130 or MS2131, it cannot tell which)', board: null, firmware: 'rom', s: false, build: null, canRestart: false };
const S = { text: 'MS2130S, running the stock firmware', board: 'MS2130S', firmware: 'stock', s: true, build: null, canRestart: false };

const SAVED = { made: true, ticked: false, name: 'ms2131-backup-20260101-120000.bin', bytes: 65536, valid: true };
const NOT_SAVED = { made: false, ticked: false };
const IMAGE = { name: 'open-ms2130-ms2131.bin', text: 'open-ms2130-ms2131.bin: 63284 bytes, valid image, for the MS2131.',
  len: 63284, board: 'MS2131', pid: 0x2131, hasCatch: true };
const IMAGE_2130 = { name: 'open-ms2130-ms2130.bin', text: 'open-ms2130-ms2130.bin: 61040 bytes, valid image, for the MS2130.',
  len: 61040, board: 'MS2130', pid: 0x2130, hasCatch: false };
const TIMES = 'Write 11.1 s, read 17.2 s.';

const CAN = { can: true, want: true, why: null };
const NO_STOCK = { can: false, want: true, why: 'Only a card that runs open-ms2130 can restart by itself.' };

function view(over) {
  return {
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
  'connected-open': { about: 'an MS2131 that runs open-ms2130 and can restart by itself', view: view({ card: OPEN }) },
  'connected-open-old': { about: 'open-ms2130 from before the restart feature', view: view({ card: OPEN_OLD }) },
  'connected-stock': { about: 'an MS2131 with the stock firmware', view: view({ card: STOCK }) },
  'connected-rom': { about: 'a card with no firmware (ROM loader), board not chosen yet', view: view({ card: ROM }) },
  'connected-s': { about: 'an MS2130S, which the page refuses', view: view({ card: S }) },
  'backing-up': {
    about: 'a backup being read',
    view: view({ card: STOCK, busy: 'backup' }),
    after: () => { progress('backup', { label: 'Reading page 92 of 256', fraction: 92 / 256 }); elapsed('backup', 21); },
  },
  'backed-up': { about: 'the backup was saved', view: view({ card: OPEN, backup: SAVED }) },
  'image-chosen': { about: 'everything ready to write, restart possible', view: ready({}) },
  'image-release': {
    about: 'the latest release, downloaded and checked',
    view: view({ card: OPEN, backup: NOT_SAVED, restart: CAN, source: 'release',
      hosted: { pending: false, release: 'v0.3.0', main: '9046e9e, 2026-12-25' },
      image: { ...IMAGE, name: 'open_ms2131-v0.3.0.bin', text: 'Latest release v0.3.0: open_ms2131-v0.3.0.bin, 63284 bytes, valid image, for the MS2131.',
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
    view: ready({ verifyResult: { kind: 'ok', text: 'The card matches open-ms2130-ms2131.bin.' } }),
  },
  'verify-different': {
    about: 'compare: the card holds something else',
    view: ready({ verifyResult: { kind: 'bad', text: "The card doesn't match open-ms2130-ms2131.bin. First difference: 0x00030: flash 02, image 12." } }),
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
    view: ready({ outcome: { kind: 'restarted', text: `${TIMES} It runs build 6bff1cea now.` } }),
  },
  'done-replug': {
    about: 'success: the card needs a replug',
    view: ready({ card: STOCK, restart: NO_STOCK, outcome: { kind: 'replug', text: 'Write 37.2 s, read 55.0 s.' } }),
  },
  'done-check': {
    about: 'success: the card restarted, but the browser did not show it to the page again',
    view: view({ cardGone: 'The MS2131 should have restarted. Press Connect to check.', image: IMAGE, outcome: { kind: 'check', text: TIMES } }),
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
};

/** Show one state. An unknown name shows the start state and lists the names in the log. */
export function show(name) {
  setup();
  const state = STATES[name] ?? STATES.start;
  $('have-backup').checked = !!state.view.backup.ticked;
  render(state.view);
  state.after?.();
  const names = Object.keys(STATES).join(', ');
  if (!STATES[name]) lastResult('warn', `No demo state "${name}". The states are: ${names}`);
  else {
    log(`Demo state "${name}": ${state.about}`);
    log(`All states: ${names}`);
  }
}
