// SPDX-License-Identifier: MIT
//
// The page: what the buttons do. All protocol and image logic is in the other modules, and what
// the page shows is in src/ui.js; this file keeps the state, runs one operation at a time and
// hands ui.js a description of where things stand.
//
// Nothing here sends data anywhere. The only requests the page makes are the ones of
// src/hosted.js, for firmware that is served next to the page. Nothing shows a serial number: WebHID does not give the page the USB serial
// string, and the bytes of a backup are only ever offered as a local download.

import { boardByName, boardByPid, Refused } from './protocol.js';
import { loadImage } from './image.js';
import { backup, verify, flash } from './flash.js';
import { hasWebHid, requestCard, openDevice, identify, describe } from './webhid.js';
import { readStatus, startImage, restartCard, imageHasCatch, cardBlocker, statusBlocker, whyNotText, WHY_NOT } from './reload.js';
import { waitForRestart } from './reconnect.js';
import { loadIndex, fetchHosted } from './hosted.js';
import { $, render, progress, elapsed, log, lastResult, clearResult, setup, unfold } from './ui.js';

const state = {
  device: null,
  info: null, // { s, board, firmware, shape }
  transport: null,
  status: null, // what open-ms2130 says about itself (readStatus), or null
  busy: null, // 'backup' | 'verify' | 'write' | 'restart'
  restarting: false, // the card is leaving USB because the page asked it to
  backupMade: false, // a backup of the connected card was read in this session
  backupFile: null, // { name, bytes, valid }
  backupError: null,
  backupUrl: null,
  source: 'file', // where the firmware comes from: 'file' | 'release' | 'main'
  hosted: null, // what firmware/index.json offers (loadIndex), null until it was asked
  image: null, // a file that passed the image checks: { bytes, name, text, len, pid, board, hasCatch, check, from }
  imageError: null,
  imageNote: null, // a download that is running, or what it is waiting for
  verifyResult: null,
  wantRestart: true, // the "Restart the card after writing" box
  outcome: null, // of the last write, see src/ui.js
  restartNote: null,
  connectError: null,
  cardGone: null,
};

const DONE = ['restarted', 'replug', 'check']; // outcomes of a write that was checked

function forcedBoard() {
  return boardByName($('board').value);
}

/** May the card restart by itself, and with this image? { can, why } */
function restartAbility(withImage) {
  if (!state.info) return { can: false, why: null };
  const target = withImage ? forcedBoard() ?? state.info.board : state.info.board;
  let why = cardBlocker(state.info, target) ?? statusBlocker(state.status);
  if (!why && withImage && state.image && !state.image.hasCatch) why = 'image';
  return { can: !why, why: why ? WHY_NOT[why] : null };
}

function paint() {
  const info = state.info;
  render({
    env: { webhid: hasWebHid(), secure: !!window.isSecureContext, demo: null },
    busy: state.busy,
    card: info && {
      text: describe(info),
      board: info.board?.name ?? null,
      firmware: info.firmware,
      s: info.s,
      build: state.status?.build ?? null,
      canRestart: restartAbility(false).can,
    },
    cardGone: state.cardGone,
    connectError: state.connectError,
    restartNote: state.restartNote,
    forced: forcedBoard()?.name ?? null,
    backup: { made: state.backupMade, ticked: $('have-backup').checked, ...state.backupFile, error: state.backupError },
    source: state.source,
    hosted: { pending: !state.hosted, release: state.hosted?.release?.label ?? null, main: state.hosted?.main?.label ?? null },
    image: state.image,
    imageError: state.imageError,
    imageNote: state.imageNote,
    verifyResult: state.verifyResult,
    restart: { ...restartAbility(true), want: state.wantRestart },
    outcome: state.outcome,
  });
}

function plain(message) {
  return String(message).replace(/^REFUSED: /, '');
}

function forget(why) {
  state.device = state.info = state.transport = state.status = null;
  state.backupMade = false;
  state.backupFile = state.backupError = null;
  state.cardGone = why;
}

/** Take a card that was opened: by the chooser, or one that came back after a restart */
async function adopt(card, sameCard) {
  if (state.device && state.device !== card.device && state.device.opened) await state.device.close().catch(() => {});
  state.device = card.device;
  state.info = card.info;
  state.transport = card.transport;
  state.status = null;
  state.cardGone = null;
  if (!sameCard) {
    state.backupMade = false;
    state.backupFile = state.backupError = null;
    state.verifyResult = null;
    $('have-backup').checked = false;
    if (state.outcome && DONE.includes(state.outcome.kind)) state.outcome = null;
  }
  log(`Connected: ${describe(card.info)}`);
  if (card.info.firmware === 'open-ms2130') {
    // Status pages are read-only and only open-ms2130 has them. Without an answer the card is
    // simply treated as one that cannot restart by itself.
    try {
      state.status = await readStatus(card.transport);
      const s = state.status;
      if (s) log(`Firmware status protocol ${s.proto}${s.build ? `, build ${s.build.id} (commit ${s.build.count})` : ''}`);
    } catch (e) {
      log(`The firmware did not say what it is: ${e.message || e}`);
    }
  }
}

async function onConnect() {
  if (state.busy) return;
  clearResult();
  state.connectError = state.restartNote = null;
  try {
    const card = await requestCard();
    if (!card) return; // the chooser was closed: what was connected stays
    await adopt(card, false);
    syncHosted(); // not awaited: the page shows the card while a download for it runs
    if (card.info.s) {
      lastResult('warn', 'This is an MS2130S or its ROM loader, which this page does not support yet. ' +
        'Use open-ms2130-flash on Linux or macOS for it.');
    }
  } catch (e) {
    const message = e.message || String(e);
    state.connectError = { text: message, linux: /udev|hidraw/.test(message) };
    lastResult('bad', message);
  } finally {
    paint();
  }
}

let clock = null;

function stopClock() {
  if (clock) clearInterval(clock);
  clock = null;
}

function startClock(slot) {
  stopClock();
  const t0 = performance.now();
  elapsed(slot, 0);
  clock = setInterval(() => elapsed(slot, (performance.now() - t0) / 1000), 500);
  clock.unref?.();
}

/**
 * One operation at a time, with its progress and a guard on leaving the page.
 * slot = 'backup' | 'verify' | 'write'; op gets the options for src/flash.js and the error that
 * ends it goes to onError.
 */
async function run(slot, firstLabel, onProgress, op, onError) {
  if (state.busy || !state.transport) return;
  state.busy = slot;
  state.restartNote = null;
  clearResult();
  progress(slot, { label: firstLabel, fraction: 0 });
  startClock(slot);
  paint();
  try {
    await op({ forced: forcedBoard(), progress: (what, done, total) => progress(slot, onProgress(what, done, total)), log });
  } catch (e) {
    onError(e);
  } finally {
    stopClock();
    state.busy = null;
    paint();
  }
}

const pages = (verb) => (what, done, total) => ({ label: `${verb} page ${done} of ${total}`, fraction: done / total });

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function onBackup() {
  state.backupError = null;
  return run('backup', 'Getting the card ready', pages('Reading'), async (opts) => {
    const r = await backup(state.transport, state.info, opts);
    if (state.backupUrl) URL.revokeObjectURL(state.backupUrl);
    // A Blob in this tab's memory, saved through the browser's own download: it goes nowhere else
    state.backupUrl = URL.createObjectURL(new Blob([r.data], { type: 'application/octet-stream' }));
    const link = $('backup-link');
    link.href = state.backupUrl;
    link.download = `${(state.info.board?.name ?? 'rom-loader').toLowerCase()}-backup-${stamp()}.bin`;
    link.hidden = false;
    link.click();
    state.backupMade = true;
    state.backupFile = { name: link.download, bytes: r.data.length, valid: r.valid };
    const kind = r.valid ? 'valid image' : 'not a bootable image';
    progress('backup', { label: `Done in ${r.readSeconds.toFixed(1)} s`, fraction: 1 });
    lastResult(r.valid ? 'ok' : 'warn',
      `Backup read: ${r.data.length} bytes (${kind}), ${r.readSeconds.toFixed(1)} s.\n` +
      `Saved as ${link.download}. If no download started, use the "Save it again" link.`);
  }, (e) => {
    progress('backup', null);
    state.backupError = `The backup failed: ${plain(e.message || e)}`;
    lastResult(e instanceof Refused ? 'warn' : 'bad', e.message || String(e));
  });
}

/** The checks every image goes through, whether it comes from the disk or from firmware/ */
function checkedImage(bytes, name, title = name) {
  const img = loadImage(bytes, name); // the same checks run again before a write
  const hex = (v) => v.toString(16).padStart(4, '0');
  const board = boardByPid(img.pid);
  const forWhat = board ? `for the ${board.name}` : img.pid ? `for the unknown USB ID 345f:${hex(img.pid)}` : 'does not say which board it is for';
  return {
    bytes,
    name,
    text: `${title}${title === name ? ':' : ','} ${img.len} bytes, valid image, ${forWhat}.`,
    len: img.len,
    pid: img.pid,
    board: board?.name ?? null,
    hasCatch: imageHasCatch(img),
  };
}

let loads = 0; // counts choices, so that a download that was overtaken is dropped

/** Another image is chosen: what the last write said about the one before no longer describes it */
function staleOutcome() {
  if (state.outcome && [...DONE, 'refused'].includes(state.outcome.kind)) state.outcome = null;
}

async function onImage() {
  const file = $('image').files[0];
  loads++; // a download that is still running is not wanted any more
  state.image = state.imageError = state.imageNote = state.verifyResult = null;
  staleOutcome();
  if (!file) return paint();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    state.image = checkedImage(bytes, file.name);
    log(state.image.text);
  } catch (e) {
    state.imageError = e.message || String(e);
    log(state.imageError);
  }
  return paint();
}

/**
 * "Latest release" or "Latest main build" is chosen: get the image for the board, unless the
 * page already has it. The download is checked against its checksums in src/hosted.js; after
 * that it is an image like any other, except that one for another board is not kept at all.
 */
async function syncHosted() {
  const channel = state.source;
  if (channel === 'file' || !state.info || state.info.s) return undefined;
  const board = (forcedBoard() ?? state.info.board)?.name ?? null;
  if (state.image?.from === `${channel}/${board}`) return undefined;
  const mine = ++loads;
  state.image = state.imageError = state.verifyResult = null;
  staleOutcome();
  const title = channel === 'release' ? 'Latest release' : 'Latest main build';
  if (!board) {
    state.imageNote = 'Choose the board first (step 1).';
    return paint();
  }
  state.imageNote = `Downloading the ${title.toLowerCase()} for the ${board}.`;
  paint();
  let image = null;
  let error = null;
  try {
    const got = await fetchHosted(state.hosted, channel, board);
    for (const note of got.notes) log(note);
    image = checkedImage(got.bytes, got.name, `${title} ${got.version}: ${got.name}`);
    if (image.board !== board) {
      const says = image.board ? `is for the ${image.board}` : "doesn't say which board it is for";
      throw new Error(`${got.name} ${says}, so it won't be used for this ${board}. Use a file from your computer instead.`);
    }
    image.check = got.check;
    image.from = `${channel}/${board}`;
  } catch (e) {
    image = null;
    error = e.message || String(e);
  }
  if (mine !== loads) return undefined; // something else was chosen in the meantime
  state.imageNote = null;
  state.image = image;
  state.imageError = error;
  log(image ? `${image.text} ${image.check}` : error);
  return paint();
}

function onSource(source) {
  if (state.busy || state.source === source) return undefined;
  state.source = source;
  if (source === 'file') return onImage(); // back to the file that is in the file field, if any
  return syncHosted();
}

function onVerify() {
  if (!state.image) return undefined;
  state.verifyResult = null;
  const name = state.image.name;
  const onProgress = (what, done, total) => (done === total
    ? { label: 'Comparing', fraction: 1 }
    : { label: `Reading page ${done} of ${total}`, fraction: done / total });
  return run('verify', 'Getting the card ready', onProgress, async (opts) => {
    const r = await verify(state.transport, state.info, state.image.bytes, { ...opts, fileName: name });
    progress('verify', null);
    state.verifyResult = r.ok
      ? { kind: 'ok', text: `The card matches ${name}.` }
      : { kind: 'bad', text: `The card doesn't match ${name}. First difference: ${r.message.replace(/^DIFFERENT:? (at )?/, '')}.` };
    lastResult(r.ok ? 'ok' : 'bad', `${r.message}\nRead ${r.readSeconds.toFixed(1)} s`);
  }, (e) => {
    progress('verify', null);
    state.verifyResult = { kind: e instanceof Refused ? 'warn' : 'bad', text: plain(e.message || e) };
    lastResult(e instanceof Refused ? 'warn' : 'bad', e.message || String(e));
  });
}

async function permitted() {
  try {
    return (await navigator.hid.getDevices?.()) ?? [];
  } catch {
    return [];
  }
}

/**
 * Let the card restart and look for it again. ask = () => startImage(...) or restartCard(...).
 * Returns { outcome, why? }: 'not' (it was not asked or did not agree: nothing happened),
 * 'stayed', 'back' (connected again, runs open-ms2130), 'none', 'rom'.
 */
async function restartAndFind(ask) {
  const device = state.device;
  const boardName = state.info.board.name;
  const before = await permitted();
  state.restarting = true;
  try {
    const r = await ask();
    if (!r.started) {
      const why = whyNotText(r);
      log(`No restart: ${why}${r.message ? ` (${r.message})` : ''}`);
      return { outcome: 'not', why, code: r.code };
    }
    log('The card agreed to restart. Waiting for it to come back.');
    const found = await waitForRestart(navigator.hid, device, { identify, before });
    if (found.outcome === 'stayed') {
      log('The card did not leave USB.');
      return found;
    }
    if (found.outcome === 'back') {
      try {
        await adopt(await openDevice(found.device), true);
        if (state.info.firmware === 'open-ms2130') return found;
        return { outcome: 'none' }; // connected, but not what was expected: let the person look
      } catch (e) {
        log(`The card is back, but it could not be opened: ${e.message || e}`);
      }
    }
    if (found.outcome === 'rom') {
      log('The card came back as the ROM loader.');
      forget('The card came back in recovery mode. Connect it again to write firmware.');
      return found;
    }
    log('The browser did not show the card to the page again.');
    forget(`The ${boardName} should have restarted. Press Connect to check.`);
    return { outcome: 'none' };
  } finally {
    state.restarting = false;
  }
}

/** Bring the result of a write into view: it may be below the edge of the window */
function revealOutcome() {
  if (!state.outcome) return;
  const done = DONE.includes(state.outcome.kind);
  (done ? $('step-5') : $('step-4')).scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
}

function onFlash() {
  if (!state.image || !state.info) return undefined; // the button is off then; nothing to write
  if (state.outcome && DONE.includes(state.outcome.kind)) return undefined; // off as well: "Write another file" first
  const target = forcedBoard() ?? state.info?.board;
  const name = state.image.name;
  const ok = window.confirm(
    `Write ${name} to the ${target ? target.name : 'card'}?\n\n` +
    "This erases the card first. Don't unplug it or close this tab until the page says it's done.",
  );
  if (!ok) return undefined;
  state.outcome = state.verifyResult = null;
  const stockSerial = state.info.firmware === 'stock' && target?.pid === 0x2131;
  const onProgress = (what, done, total) => {
    if (what === 'Writing') return { label: `Writing page ${done} of ${total}`, fraction: 0.02 + (0.38 * done) / total };
    if (done === total) return { label: 'Comparing', fraction: 0.99 };
    return { label: `Reading back page ${done} of ${total}`, fraction: 0.4 + (0.58 * done) / total };
  };
  return run('write', 'Checking the card and erasing it', onProgress, async (opts) => {
    const bytes = state.image.bytes;
    const r = await flash(state.transport, state.info, bytes, { ...opts, fileName: name });
    const times = `Write ${r.writeSeconds.toFixed(1)} s, read ${r.readSeconds.toFixed(1)} s`;
    if (!r.ok) {
      progress('write', null);
      state.outcome = { kind: 'mismatch', text: `${r.message}. ${times}.` };
      lastResult('bad', `${r.message}\n${times}\n` +
        'The image was written but the flash does not match it. Leave the card plugged in and write again.');
      return;
    }
    const verified = r.message.split('\n')[0];
    const able = restartAbility(true);
    let restart = { outcome: 'off' };
    if (able.can && state.wantRestart) {
      // The write is over: from here on the card may be unplugged without harm
      state.busy = 'restart';
      progress('write', { label: 'Restarting the card', fraction: null });
      paint();
      restart = await restartAndFind(() => startImage(state.transport, state.info, loadImage(bytes, name), { forced: opts.forced }));
    }
    progress('write', null);
    if (restart.outcome === 'back') {
      const build = state.status?.build ? ` It runs build ${state.status.build.id} now.` : '';
      state.outcome = { kind: 'restarted', text: `${times}.${build}` };
      lastResult('ok', `${verified}\nThe card restarted and runs the new firmware\n${times}`);
    } else if (restart.outcome === 'none') {
      state.outcome = { kind: 'check', text: `${times}.` };
      lastResult('ok', `${verified}\nThe card should have restarted. Press Connect to check.\n${times}`);
    } else if (restart.outcome === 'rom') {
      state.outcome = { kind: 'rom' };
      lastResult('warn', `${verified}\nThe card came back as the ROM loader (534d:2130): its loader did not accept the image.\n${times}`);
    } else {
      let why = '';
      if (restart.outcome === 'not') why = ` The card didn't restart: ${restart.why}`;
      if (restart.outcome === 'stayed') why = " The card was asked to restart, but it didn't.";
      state.outcome = { kind: 'replug', text: `${times}.${why}` };
      lastResult('ok', `${r.message}\n${times}\nAfter the replug, press Connect again.`);
    }
  }, (e) => {
    progress('write', null);
    const message = e.message || String(e);
    if (e instanceof Refused) {
      state.outcome = { kind: 'refused', text: plain(message) };
      lastResult('warn', message);
    } else if (e.afterErase) {
      state.outcome = { kind: 'broken', text: message.split('\n')[0], stockSerial };
      lastResult('bad', `${message}\n` +
        'If the card is still plugged in, press "Write again". If it was unplugged, plug it in: it ' +
        'starts in the ROM loader. Press Connect, choose the board, and write again.');
    } else if (e.afterWrite) {
      state.outcome = { kind: 'unread', text: message };
      lastResult('bad', `The image was written, but reading it back failed.\n${message}`);
    } else {
      state.outcome = { kind: 'trouble', text: message };
      lastResult('bad', message);
    }
  }).then(revealOutcome);
}

/** "Write another file" under the result of a write: steps 3 and 4 as before that write */
function onAgain() {
  if (state.busy) return;
  state.outcome = null;
  unfold(3);
  paint();
  $('step-3').scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
}

/** The "Restart the card" button: start the firmware in the flash again, without a write */
async function onRestart() {
  if (state.busy || !state.transport || !restartAbility(false).can) return;
  state.busy = 'restart';
  state.restartNote = { kind: 'info', text: 'Restarting. This takes a few seconds.' };
  clearResult();
  paint();
  try {
    const r = await restartAndFind(() => restartCard(state.transport, state.info));
    const replug = r.code === 3
      ? 'Write a firmware file before you unplug the card.'
      : 'To restart it, unplug the card and plug it back in.';
    state.restartNote = {
      back: { kind: 'ok', text: 'The card restarted.' },
      not: { kind: 'warn', text: `The card didn't restart. ${r.why} ${replug}` },
      stayed: { kind: 'warn', text: "The card was asked to restart, but it didn't. Unplug it and plug it back in." },
      none: { kind: 'info', text: 'The card should have restarted. Press Connect to check.' },
      rom: { kind: 'warn', text: "The card came back in recovery mode: the chip didn't accept the firmware on it. " +
        'Press Connect, pick "USB Video" (Vendor: 0x534D), choose the board and write a firmware file.' },
    }[r.outcome];
    lastResult(r.outcome === 'back' ? 'ok' : 'warn', state.restartNote.text);
  } finally {
    state.busy = null;
    paint();
  }
}

function start() {
  setup();
  $('connect').addEventListener('click', onConnect);
  $('backup').addEventListener('click', onBackup);
  $('image').addEventListener('change', onImage);
  $('verify').addEventListener('click', onVerify);
  $('flash').addEventListener('click', onFlash);
  $('restart').addEventListener('click', onRestart);
  $('again').addEventListener('click', onAgain);
  $('have-backup').addEventListener('change', paint);
  $('board').addEventListener('change', () => {
    paint();
    return syncHosted();
  });
  for (const source of ['file', 'release', 'main']) {
    $(`src-${source}`).addEventListener('change', () => onSource(source));
  }
  $('restart-opt').addEventListener('change', () => {
    state.wantRestart = $('restart-opt').checked;
    paint();
  });

  if (hasWebHid()) {
    navigator.hid.addEventListener('disconnect', (e) => {
      if (e.device !== state.device || state.restarting) return;
      log('The card was unplugged.');
      forget('The card was unplugged. Plug it in and connect again.');
      paint();
    });
  }
  window.addEventListener('beforeunload', (e) => {
    if (state.busy) e.preventDefault();
  });
  paint();
  loadIndex().then((index) => {
    state.hosted = index;
    if (index.why) log(`No firmware to download from this page: ${index.why}.`);
    else log(`This page offers ${[index.release && `release ${index.release.label}`, index.main && `main build ${index.main.label}`].filter(Boolean).join(' and ')}.`);
    paint();
  });
}

start();
