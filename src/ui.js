// SPDX-License-Identifier: MIT
//
// What the page shows. render() takes a plain description of the state (a "view") and sets
// texts, classes, hidden and disabled on the elements of index.html. Nothing here talks to a
// card: src/app.js makes views from what really happens, src/demo.js makes them up.
//
// Only properties are set on elements that index.html already has, so the same code runs
// against the stand-in for the page in tests/.
//
// A view:
//   env       { webhid, secure, demo }
//   busy      null | 'backup' | 'verify' | 'write' | 'restart'
//   card      null | { text, board, firmware, s, build, canRestart, looksMs2131 }
//             board = 'MS2130' | 'MS2131' | 'MS2130S' | null,
//             firmware = 'open-ms2130' | 'stock' | 'rom' | 'unknown' (an S board: it cannot be told),
//             build = null | { id, count, dirty },
//             looksMs2131 = a card in recovery mode whose flash holds what looks like an MS2131's
//             serial number: a hint for choosing the board, never a choice
//   cardGone  what to say instead of "No card connected." (or null)
//   connectError  null | { text, linux }
//   restartNote   null | { kind, text }       about the "Restart the card" button
//   forced    the board the user chose, or null
//   backup    { made, ticked, name, bytes, valid, error, empty }
//             empty = the card was read and its flash is erased: nothing was saved
//   source    'file' | 'release' | 'main'     where the firmware comes from (step 3)
//   hosted    { pending, release, main }      what firmware/ next to the page offers: release and
//             main are the version to show ('v0.3.0', '9046e9e, 2026-12-25') or null; mainPinned
//             and mainPreRelease say that main is a tested build, and a pre-release; pending
//             while the page is still asking. Without it both choices are off.
//   image     null | { name, text, len, board, pid, hasCatch, check }
//   imageError    null | text
//   imageNote     null | text                 instead of "No file chosen yet." (a download running)
//   verifyResult  null | { kind, text }
//   restart   { can, want, why }              the "Restart the card after writing" box
//   outcome   null | { kind, text, stockSerial, warn }
//             warn ('restarted') = null | text: the card runs the same build as before the write
//             kind = 'restarted' | 'replug' | 'check'   (written and checked)
//                  | 'refused' | 'trouble' | 'broken' | 'unread' | 'mismatch' | 'rom'
//   tools     "Card status" and "Settings" below the steps: two sections that open. Their
//             texts are made in src/status.js. Whether they are open is the page's own business
//             (a <details> each): nothing here opens or closes them.
//             summary   the one line next to "Card status", useful while it is closed
//             ready     the card is one that has status and settings: the rest is shown
//             live      null | { input, sending, link, latency, colour, picture, hdr, clocks, firmware }
//                       the first four are shown at once, the rest under "More"; colour, picture,
//                       hdr and clocks are null when the card has no such line
//             error     null | text: the last read failed
//             auto      the "Every 2 seconds" box
//             settingsSummary  the one line next to "Settings"
//             noSave    null | text: why nothing can be saved on this card
//             settings  null | { latency, pillarbox, firstcopy, hdr, jack }, each
//                       { shown, why, value, now, saved, same, note, extremeWhy, nativeWhy }
//                       shown = the board has it, why = null | why the control is off,
//                       value = what the control is set to (a jack level in dB, -74 = muted),
//                       now = null | the live value in words, where the control cannot say it,
//                       saved = what the card starts with, in words, same = that is the live
//                       value and was saved (nothing to save),
//                       note = null | { kind, text } about the last change,
//                       extremeWhy (latency) = null | why "Extreme" cannot be chosen,
//                       nativeWhy (pillarbox) = null | why "Native" cannot be chosen
//             busy 'setting' = a setting is being changed

import { LINKS } from './links.js';
import { VERSION } from './version.js';

export const $ = (id) => document.getElementById(id);

const SUCCESS = ['restarted', 'replug', 'check'];
const OUTCOMES = [...SUCCESS, 'refused', 'trouble', 'broken', 'unread', 'mismatch', 'rom'];
const SLOTS = { backup: 'backup', verify: 'verify', write: 'write' };
export const SETTING_NAMES = Object.freeze(['latency', 'pillarbox', 'firstcopy', 'hdr', 'jack']);
const NO_TOOLS = { summary: 'Connect a card first.', settingsSummary: 'Connect a card first.', ready: false, live: null, error: null,
  auto: false, noSave: null, settings: null };

// Steps 2 and 3 fold to one line once everything is ready for the write; "Show" opens them again
const unfolded = { 2: false, 3: false };
let lastView = null;

function show(id, on) {
  $(id).hidden = !on;
}

function text(id, t) {
  $(id).textContent = t;
}

const RUNS = {
  'open-ms2130': 'open-ms213x',
  stock: 'Stock firmware (what the card came with)',
  rom: 'None. The card is in recovery mode.',
};

const NOTES = {
  'open-ms2130': 'Writing takes about half a minute.',
  stock: 'The stock firmware is slow: about a minute to back up and a minute and a half to write.',
  rom: '',
};

const BACKUP_TIME = {
  'open-ms2130': 'About 20 seconds.',
  stock: 'About a minute on the stock firmware.',
  rom: "Only saves what's left on the card. About 25 seconds.",
};

const WRITE_TIME = {
  'open-ms2130': 'about half a minute',
  stock: 'about a minute and a half on the stock firmware',
  rom: 'about 40 seconds',
};

export function fmtBytes(n) {
  return `${String(n).replace(/\B(?=(\d{3})+$)/g, ',')} bytes`;
}

export function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Step 4 in one line after a write that did not end well, once the card is ready for another
// try; the box below it has the way back
const FAILED = {
  refused: 'Refused. Nothing was written.',
  trouble: "Couldn't talk to the card. Nothing was written.",
  broken: 'The write was interrupted. The card may have no working firmware now.',
  unread: "Written, but the page couldn't read it back to check.",
  mismatch: "The write failed: the card doesn't match the file.",
  rom: "The chip didn't accept the firmware. The card is in recovery mode.",
};

function flashHint(v, board, backedUp, out) {
  // A write that was checked stays true when the card has left since
  if (SUCCESS.includes(out) && v.image) {
    return v.card && board ? `${v.image.name} is on the ${board}.` : `${v.image.name} was written and checked.`;
  }
  if (!v.card) return 'Connect a card first.';
  if (v.card.s) return "The MS2130S and MS2131S aren't supported yet.";
  if (!backedUp) return 'Back up first (step 2), or tick the box there.';
  if (!board && !v.image) return 'Choose the board first (step 1).';
  if (!v.image) return 'Choose a firmware file first (step 3).';
  if (!board) return 'Choose the board first (step 1).';
  if (v.busy === 'write') return `Writing ${v.image.name} to the ${board}.`;
  if (v.busy === 'restart' && !v.restartNote) return 'Written and checked. Restarting the card.';
  // Everything is in place for another try: say how the last one ended, not "Ready"
  if (FAILED[out]) return FAILED[out];
  return `Ready to write ${v.image.name} to the ${board}.`;
}

function backupSummary(v, supported) {
  const b = v.backup;
  if (!v.card) return 'Connect a card first.';
  if (!supported) return "This card isn't supported.";
  if (v.busy === 'backup') return 'Reading the card.';
  if (b.error) return b.error;
  if (b.empty && !b.made) {
    return "The card's flash is empty, so there is nothing to back up and nothing was saved." + (b.ticked ? '' : ' Tick the box to go on.');
  }
  if (b.made) {
    const what = b.valid ? 'a complete firmware' : 'not a firmware that can start';
    return `Saved as ${b.name} (${fmtBytes(b.bytes)}, ${what}). Check that it's in your downloads folder.`;
  }
  if (b.ticked) return 'Skipped.';
  if (v.card.firmware === 'rom') return 'A card in recovery mode has no working firmware to back up. Tick the box to go on.';
  return 'Not backed up yet.';
}

function imageWarning(v, board) {
  const img = v.image;
  if (!img || !v.card || v.card.s) return null;
  if (img.board && board && img.board !== board) {
    return `This file is for the ${img.board}. The card is an ${board}. It won't be written.`;
  }
  if (!img.board && img.pid) return "This file is for a board this page doesn't know. It won't be written.";
  if (!img.board && !v.forced) {
    return "This file doesn't say which board it's for. It won't be written unless you choose the board in step 1.";
  }
  return null;
}

/** Set the whole page from a view (see the top of this file) */
export function render(v) {
  lastView = v;
  const card = v.card;
  const busy = v.busy;
  const usable = v.env.webhid && v.env.secure;
  const supported = !!card && !card.s;
  const board = v.forced ?? card?.board ?? null;
  const backedUp = v.backup.made || v.backup.ticked;
  const out = v.outcome?.kind ?? null;
  const success = SUCCESS.includes(out);
  const ready = supported && !!v.image && backedUp && !!board;

  show('demo-note', !!v.env.demo);
  show('no-webhid', !v.env.webhid);
  show('insecure', v.env.webhid && !v.env.secure);

  // 1 Connect
  text('card-status', card ? card.text : v.cardGone ?? 'No card connected.');
  $('connect').disabled = !!busy || !usable;
  text('connect', card ? 'Connect another card' : 'Connect');
  $('connect').className = card ? 'quiet' : 'primary';
  text('connect-why', !v.env.webhid ? "This browser can't do this." : !v.env.secure ? "Doesn't work at this address." : '');
  show('connect-hint', !card);
  show('card-panel', supported);
  if (supported) {
    let boardText = card.board ?? (v.forced ? `${v.forced} (your choice)` : 'Unknown. Choose it below.');
    if (card.board && v.forced && v.forced !== card.board) boardText = `${v.forced} (your choice; the card says ${card.board})`;
    text('card-board', boardText);
    text('card-runs', RUNS[card.firmware]);
    show('card-build-row', !!card.build);
    if (card.build) {
      text('card-build', `${card.build.id}, commit ${card.build.count}${card.build.dirty ? ', with local changes' : ''}`);
    }
    text('card-note', NOTES[card.firmware]);
  }
  show('restart-row', supported && !!card.canRestart);
  $('restart').disabled = !!busy;
  show('restart-result', !!v.restartNote);
  if (v.restartNote) {
    $('restart-result').className = `msg ${v.restartNote.kind}`;
    text('restart-result', v.restartNote.text);
  }
  const rom = supported && card.firmware === 'rom';
  show('rom-note', rom);
  // Only a hint: the board stays the person's choice, and nothing is locked by it
  show('board-hint', rom && !!card.looksMs2131 && v.forced !== 'MS2130');
  show('board-hint-warn', rom && !!card.looksMs2131 && v.forced === 'MS2130');
  show('s-note', !!card && card.s);
  show('board-details', supported);
  text('board-summary', rom ? 'Choose the board' : 'Wrong board?');
  if (rom && !v.forced) $('board-details').open = true;
  $('board').disabled = !!busy;
  show('connect-error', !!v.connectError);
  if (v.connectError) {
    text('connect-error-text', v.connectError.text);
    show('linux-help', !!v.connectError.linux);
  }

  // 2 Back up
  const fold2 = ready && v.backup.made && busy !== 'backup';
  show('body-2', supported && (!fold2 || unfolded[2]));
  show('toggle-2', fold2);
  text('toggle-2', unfolded[2] ? 'Hide' : 'Show');
  text('backup-status', backupSummary(v, supported));
  $('backup-status').className = v.backup.error && busy !== 'backup' ? 'summary bad' : 'summary';
  $('backup').disabled = !supported || !!busy;
  text('backup', v.backup.made ? 'Back up again' : 'Back up');
  // Not the thing to press on a card in recovery mode: the summary says why
  $('backup').className = backedUp || rom ? 'quiet' : 'primary';
  show('backup-link', !!v.backup.made);
  text('backup-hint', supported && !v.backup.made ? BACKUP_TIME[card.firmware] : '');
  show('backup-private', supported && board === 'MS2131');
  $('have-backup').disabled = !!busy;
  show('backup-intro', !v.backup.made && !rom);
  show('backup-gate', !v.backup.made);

  // 3 Choose the firmware
  const fold3 = ready && busy !== 'verify' && !v.verifyResult && !imageWarning(v, board);
  show('body-3', supported && (!fold3 || unfolded[3]));
  show('toggle-3', fold3);
  text('toggle-3', unfolded[3] ? 'Hide' : 'Show');
  const source = v.source ?? 'file';
  for (const name of ['release', 'main']) {
    const version = v.hosted?.[name] ?? null;
    $(`src-${name}`).disabled = !version || !!busy;
    $(`src-${name}`).checked = source === name;
    $(`label-${name}`).className = version ? 'source' : 'source is-off';
    text(`tag-${name}`, version ?? (v.hosted?.pending ? 'checking' : 'not available here'));
  }
  // A pinned build was chosen by hand after it ran on real cards; it is not the newest one
  const pinned = !!v.hosted?.mainPinned;
  const preRelease = pinned && !!v.hosted?.mainPreRelease;
  text('title-main', preRelease ? 'Tested pre-release' : pinned ? 'Tested main build' : 'Latest main build');
  text('hint-main', preRelease ? 'A pre-release of open-ms213x, newer than the release, and tried on real MS2130 and MS2131 cards before it was put here. Not a final release.' : pinned ? "Newer than the release, and tried on real MS2130 and MS2131 cards before it was put here. Not an official release." : 'Newest fixes, less tested.');
  $('src-file').disabled = !!busy;
  $('src-file').checked = source === 'file';
  show('file-row', source === 'file');
  let imageText = v.imageNote ?? (source === 'file' ? 'No file chosen yet.' : 'No firmware chosen yet.');
  if (!card) imageText = 'Connect a card first.';
  else if (!supported) imageText = "This card isn't supported.";
  else if (v.imageError) imageText = v.imageError;
  else if (v.image) imageText = v.image.text;
  text('image-status', imageText);
  $('image-status').className = supported && v.imageError ? 'summary bad' : 'summary';
  $('image').disabled = !!busy;
  show('image-facts', !!v.image);
  if (v.image) {
    text('image-board', v.image.board ?? (v.image.pid ? "A board this page doesn't know" : "The file doesn't say"));
    text('image-size', fmtBytes(v.image.len));
    text('image-check', v.image.check ?? 'Passed');
    text('image-start', v.image.hasCatch ? 'The card can restart by itself' : 'Unplug the card and plug it back in');
  }
  const warning = imageWarning(v, board);
  show('image-warn', !!warning);
  text('image-warn', warning ?? '');
  $('verify').disabled = !supported || !v.image || !!busy;
  show('verify-result', !!v.verifyResult);
  if (v.verifyResult) {
    $('verify-result').className = `msg ${v.verifyResult.kind}`;
    text('verify-result', v.verifyResult.text);
  }

  // 4 Write
  // After a write that was checked the options are put away: step 5 has the result and the
  // way to write once more
  show('body-4', ready && !success);
  text('flash-hint', flashHint(v, board, backedUp, out));
  $('flash').disabled = !ready || !!busy || success;
  text('flash', out ? 'Write again' : 'Write firmware');
  if (ready) {
    text('write-plan', `Erases the card, writes the file and checks it. Takes ${WRITE_TIME[card.firmware]}.`);
  }
  $('restart-opt').disabled = !v.restart.can || !!busy;
  $('restart-opt').checked = v.restart.can && v.restart.want;
  text('restart-why', v.restart.can
    ? 'Otherwise the new firmware starts the next time you plug the card in.'
    : `${v.restart.why ?? "This card can't restart by itself."} Unplug it and plug it back in afterwards.`);
  for (const kind of OUTCOMES) show(`out-${kind}`, out === kind);
  if (out && out !== 'rom') text(`out-${out}-text`, v.outcome.text ?? '');
  show('out-broken-serial', out === 'broken' && !!v.outcome.stockSerial);
  show('out-restarted-warn', out === 'restarted' && !!v.outcome.warn);
  text('out-restarted-warn', (out === 'restarted' && v.outcome.warn) || '');
  show('busy', busy === 'write');

  // 5 Done
  show('done-hint', !success);
  show('again-row', success && ready);
  $('again').disabled = !!busy;

  // Card status and settings: below the steps, and no part of them
  const t = v.tools ?? NO_TOOLS;
  text('tools-status', t.summary);
  // greyed while the card has neither (no card, stock firmware, recovery mode, an MS2130S)
  for (const id of ['tools', 'settings']) $(id).className = t.ready ? 'tool' : 'tool is-off';
  show('tools-body', !!t.ready);
  show('live-facts', !!t.live);
  show('live-more', !!t.live);
  if (t.live) {
    for (const line of ['input', 'sending', 'link', 'latency', 'firmware']) text(`live-${line}`, t.live[line]);
    for (const line of ['colour', 'picture', 'hdr', 'clocks']) {
      show(`live-${line}-row`, (t.live[line] ?? null) !== null);
      text(`live-${line}`, t.live[line] ?? '');
    }
  }
  $('refresh').disabled = !!busy || !t.ready;
  $('auto-refresh').disabled = !t.ready;
  $('auto-refresh').checked = !!t.ready && !!t.auto;
  show('live-error', !!t.error);
  text('live-error', t.error ?? '');
  text('settings-status', t.settingsSummary ?? '');
  show('settings-box', !!t.settings);
  text('settings-nosave', t.noSave ?? '');
  for (const name of SETTING_NAMES) {
    const s = t.settings?.[name];
    show(`row-${name}`, !!s?.shown);
    if (!s?.shown) continue;
    $(`set-${name}`).disabled = !!busy || !!s.why;
    $(`set-${name}`).value = s.value ?? '';
    if (name === 'jack') {
      // the typed field next to the slider: the same value in dB, empty while muted
      $('num-jack').disabled = $('set-jack').disabled;
      $('num-jack').value = s.value === undefined || Number(s.value) < -73 ? '' : s.value;
    }
    show(`now-${name}`, !s.why && !!s.now);
    text(`now-${name}`, s.now ?? '');
    show(`saved-${name}`, !s.why);
    text(`saved-${name}`, s.same ? 'Saved as default' : s.saved ?? '');
    // nothing to save when the card already starts with this value
    show(`save-${name}`, !s.why && !s.same && !t.noSave);
    $(`save-${name}`).disabled = !!busy || !!s.why || !!s.same || !!t.noSave;
    show(`why-${name}`, !!s.why || !!s.extremeWhy || !!s.nativeWhy);
    text(`why-${name}`, s.why ?? s.extremeWhy ?? s.nativeWhy ?? '');
    show(`note-${name}`, !!s.note);
    if (s.note) {
      $(`note-${name}`).className = `msg ${s.note.kind}`;
      text(`note-${name}`, s.note.text);
    }
  }
  $('lat-extreme').disabled = !!t.settings?.latency?.extremeWhy;
  show('extreme-warn', !t.settings?.latency?.extremeWhy);
  $('shape-native').disabled = !!t.settings?.pillarbox?.nativeWhy;

  // Which step is where
  const steps = [
    supported && board ? 'done' : 'open', // a card without firmware: not done until the board is chosen
    !supported ? 'locked' : backedUp ? 'done' : 'open',
    !supported ? 'locked' : v.image ? 'done' : 'open',
    success ? 'done' : !ready ? 'locked' : 'open', // done stays done when the card has left
    success ? 'done' : 'locked',
  ];
  const current = steps.findIndex((s) => s === 'open');
  const problem = out && !success ? 3 : card?.s || v.connectError ? 0 : -1;
  steps.forEach((s, i) => {
    const n = i + 1;
    const cls = `is-${s}${i === current ? ' is-current' : ''}${i === problem ? ' is-problem' : ''}`;
    $(`step-${n}`).className = `step ${cls}`;
    $(`nav-${n}`).className = cls;
    if (i === current) $(`nav-${n}`).setAttribute?.('aria-current', 'step');
    else $(`nav-${n}`).removeAttribute?.('aria-current');
    text(`state-${n}`, i === problem ? 'Needs attention' : s === 'done' ? 'Done' : s === 'locked' ? 'Locked' : '');
  });
}

/**
 * The progress of one operation. slot = 'backup' | 'verify' | 'write';
 * p = null hides it, else { label, fraction }: fraction 0..1, or null while there is nothing to count.
 */
export function progress(slot, p) {
  const id = SLOTS[slot];
  show(`prog-${id}`, !!p);
  if (!p) return;
  const bar = $(`bar-${id}`);
  if (p.fraction === null || p.fraction === undefined) {
    bar.removeAttribute?.('value');
  } else {
    bar.max = 1000;
    bar.value = Math.round(Math.min(1, Math.max(0, p.fraction)) * 1000);
  }
  text(`text-${id}`, p.label);
}

export function elapsed(slot, seconds) {
  text(`time-${SLOTS[slot]}`, seconds === null ? '' : `${fmtTime(seconds)} so far`);
}

/** One line for the "Details" log. Callers never pass a serial number: no code here has one. */
export function log(line) {
  const el = $('log');
  el.textContent += `${new Date().toLocaleTimeString()}  ${line}\n`;
  el.scrollTop = el.scrollHeight;
}

/** The last result in the words of the native tool, kept with the log under "Details" */
export function lastResult(kind, message) {
  const el = $('result');
  el.className = `notice ${kind}`;
  el.textContent = message;
  el.hidden = false;
  for (const line of message.split('\n')) log(line);
}

export function clearResult() {
  $('result').hidden = true;
}

async function copyLog() {
  const all = ($('result').hidden ? '' : `${$('result').textContent}\n\n`) + $('log').textContent;
  try {
    await navigator.clipboard.writeText(all);
    text('copy-status', 'Copied.');
  } catch {
    text('copy-status', "The browser didn't allow it. Select the text below and copy it.");
  }
}

/** Open step 2 or 3 when it would be folded to one line */
export function unfold(n) {
  unfolded[n] = true;
}

/** The parts of the page that never change: the links, the page's version and the copy button */
export function setup() {
  for (const [id, url] of [['link-firmware', LINKS.firmware], ['link-firmware-top', LINKS.firmware], ['link-releases', LINKS.releases],
    ['link-releases-pick', LINKS.releases], ['link-project', LINKS.project]]) {
    if (!url) continue;
    const a = $(id);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  show('link-project', !!LINKS.project);
  show('project-unset', !LINKS.project);
  text('page-version', VERSION);
  log(`ms213x web tools ${VERSION}`); // first in the log: a bug report then says which page it was
  $('copy-log').addEventListener('click', copyLog);
  for (const n of [2, 3]) {
    $(`toggle-${n}`).addEventListener('click', () => {
      unfolded[n] = !unfolded[n];
      if (lastView) render(lastView);
    });
  }
}
