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
import { backup, verify, flash, looksLikeMs2131 } from './flash.js';
import { hasWebHid, requestCard, openDevice, identify, describe } from './webhid.js';
import { readStatus, startImage, restartCard, imageHasCatch, cardBlocker, statusBlocker, whyNotText, WHY_NOT } from './reload.js';
import { waitForRestart } from './reconnect.js';
import { loadIndex, fetchHosted } from './hosted.js';
import {
  readLive, readHdr, readSettings, setSetting, saveSetting, statusLines, statusDigest, settingsDigest, extremeNote, valueText,
  savedText, onOffText, jackDb, jackLevel, LATENCY, EXTREME_MIN_PROTO, NATIVE_MIN_PROTO, WHY_OFF,
} from './status.js';
import { $, render, progress, elapsed, log, lastResult, clearResult, setup, unfold, SETTING_NAMES } from './ui.js';

const state = {
  device: null,
  info: null, // { s, board, firmware, shape }
  looksMs2131: null, // a card in recovery mode: does its flash hold what looks like an MS2131's serial number? null = not known
  transport: null,
  status: null, // what open-ms213x says about itself (readStatus), or null
  live: null, // what the card sees and sends (readLive of src/status.js), or null
  settings: null, // its settings (readSettings), or null
  hdr: null, // the HDR setting of an MS2131 as last read, for the status lines
  liveError: null, // why the last read of those failed
  notes: {}, // per setting: { kind, text } about the last change
  auto: false, // the "Refresh every 2 seconds" box
  stale: false, // another card, or the same one restarted, since live and settings were read
  busy: null, // 'backup' | 'verify' | 'write' | 'restart' | 'setting' | 'look'
  restarting: false, // the card is leaving USB because the page asked it to
  backupMade: false, // a backup of the connected card was read in this session
  backupFile: null, // { name, bytes, valid }
  backupEmpty: false, // the card was read for a backup and its flash is erased: nothing was saved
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

/** Does the connected card have status pages and settings? */
function hasTools() {
  return !!state.transport && !!state.status && state.info?.firmware === 'open-ms2130' && !state.info.s;
}

/** What "Card status" and "Settings" show (the view's tools, see src/ui.js) */
function toolsView() {
  const info = state.info;
  const off = (summary) => ({ summary, settingsSummary: summary, ready: false, live: null, error: null, auto: false, noSave: null, settings: null });
  if (!info) return off('Connect a card first.');
  if (info.s) return off("The MS2130S and MS2131S aren't supported here.");
  if (info.firmware === 'rom') return off('The card is in recovery mode: write firmware first.');
  if (info.firmware !== 'open-ms2130') return off('Needs open-ms213x on the card. This card runs the stock firmware.');
  if (!state.status) return off("The firmware on the card didn't answer. It may be from before this feature.");
  const lines = state.live && statusLines(state.live);
  const set = state.settings;
  const build = state.status.build;
  const settings = set && {};
  for (const name of set ? SETTING_NAMES : []) {
    const item = set.items[name];
    if (!item.shown) settings[name] = { shown: false };
    else if (!item.available) settings[name] = { shown: true, why: item.why, note: state.notes[name] ?? null };
    else {
      const words = valueText(name, item.live);
      settings[name] = {
        shown: true,
        why: null,
        value: String(name === 'jack' ? jackDb(item.live) ?? -74 : item.live),
        // a slider has no words, and a select none for a value it has no entry for
        now: name === 'jack' || words.startsWith('value ') ? words : null,
        saved: savedText(name, item.saved),
        same: item.saved === item.live,
        note: state.notes[name] ?? null,
      };
    }
  }
  if (settings?.latency?.shown && !settings.latency.why) {
    settings.latency.extremeWhy = state.status.proto < EXTREME_MIN_PROTO ? WHY_OFF.extreme : null;
    const note = extremeNote(state.live);
    if (note && !settings.latency.note) settings.latency.note = { kind: 'info', text: note };
  }
  if (settings?.pillarbox?.shown && !settings.pillarbox.why) {
    settings.pillarbox.nativeWhy = state.status.proto < NATIVE_MIN_PROTO ? WHY_OFF.native : null;
  }
  const unread = 'Not read yet. Open this to read the card.';
  return {
    summary: lines ? statusDigest(state.live) : state.liveError ? "Couldn't read the card." : unread,
    settingsSummary: set ? settingsDigest(set.items) : state.liveError ? "Couldn't read the card." : unread,
    ready: true,
    live: lines && {
      ...lines,
      hdr: state.hdr === null ? null : onOffText(state.hdr),
      firmware: `${build ? `Build ${build.id}, commit ${build.count}${build.dirty ? ', with local changes' : ''}` : 'Build unknown'}` +
        `, status protocol ${state.status.proto}`,
    },
    error: state.liveError,
    auto: state.auto,
    noSave: set && !set.canSave ? set.whyNoSave : null,
    settings,
  };
}

function paint() {
  const info = state.info;
  syncAuto();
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
      looksMs2131: info.firmware === 'rom' && state.looksMs2131 === true,
    },
    cardGone: state.cardGone,
    connectError: state.connectError,
    restartNote: state.restartNote,
    forced: forcedBoard()?.name ?? null,
    backup: { made: state.backupMade, ticked: $('have-backup').checked, ...state.backupFile, error: state.backupError, empty: state.backupEmpty },
    source: state.source,
    hosted: { pending: !state.hosted, release: state.hosted?.release?.label ?? null, main: state.hosted?.main?.label ?? null, mainPinned: !!state.hosted?.main?.pinned, mainPreRelease: !!state.hosted?.main?.tag },
    image: state.image,
    imageError: state.imageError,
    imageNote: state.imageNote,
    verifyResult: state.verifyResult,
    restart: { ...restartAbility(true), want: state.wantRestart },
    outcome: state.outcome,
    tools: toolsView(),
  });
}

function plain(message) {
  return String(message).replace(/^REFUSED: /, '');
}

function forgetTools() {
  state.live = state.settings = state.hdr = state.liveError = null;
  state.notes = {};
}

function forget(why) {
  state.device = state.info = state.transport = state.status = state.looksMs2131 = null;
  forgetTools();
  state.backupMade = state.backupEmpty = false;
  state.backupFile = state.backupError = null;
  state.cardGone = why;
}

/** Take a card that was opened: by the chooser, or one that came back after a restart */
async function adopt(card, sameCard) {
  if (state.device && state.device !== card.device && state.device.opened) await state.device.close().catch(() => {});
  state.device = card.device;
  state.info = card.info;
  state.transport = card.transport;
  state.status = state.looksMs2131 = null;
  forgetTools();
  state.stale = true;
  state.cardGone = null;
  if (!sameCard) {
    // A board chosen by hand was chosen for the card that was connected then
    $('board').value = '';
    state.backupMade = state.backupEmpty = false;
    state.backupFile = state.backupError = null;
    state.verifyResult = null;
    $('have-backup').checked = false;
    if (state.outcome && DONE.includes(state.outcome.kind)) state.outcome = null;
  }
  log(`Connected: ${describe(card.info)}`);
  if (card.info.firmware === 'open-ms2130') {
    // Status pages are read-only and only open-ms213x has them. Without an answer the card is
    // simply treated as one that cannot restart by itself.
    try {
      state.status = await queueRead(() => readStatus(card.transport));
      const s = state.status;
      if (s) log(`Firmware status protocol ${s.proto}${s.build ? `, build ${s.build.id} (commit ${s.build.count})` : ''}`);
    } catch (e) {
      log(`The firmware did not say what it is: ${e.message || e}`);
    }
  }
}

/**
 * One user of the card at a time. A second report replaces an answer that was not read yet, so
 * nothing may talk to the card while something else does:
 *   - state.busy is the gate, as it always was: one operation at a time, and nothing starts
 *     while it is set.
 *   - The status reads (read-only, a few reports) do not set it, so that the page does not go
 *     grey every two seconds. They go through queueRead(), one after the other, and one only
 *     starts when state.busy is clear.
 *   - An operation sets state.busy first, which keeps new reads from starting, and then waits
 *     for idle(): the read that is in flight.
 */
let reading = Promise.resolve();

function queueRead(fn) {
  const p = reading.then(fn);
  reading = p.catch(() => {});
  return p;
}

const idle = () => reading;

/**
 * Read what the open sections show, and show it: "Card status" what the card sees and sends,
 * "Settings" its settings. A closed section costs no report, so with both closed nothing is read
 * at all. Does nothing while an operation runs or when the card has neither. auto = the slow
 * refresh: the status pages only.
 */
async function refresh({ auto: slow = false } = {}) {
  const wantLive = !!$('tools').open;
  const wantSettings = !!$('settings').open && !slow;
  if (state.busy || !hasTools() || (!wantLive && !wantSettings)) return;
  const transport = state.transport;
  const ctx = { proto: state.status.proto, pid: state.info.board.pid };
  try {
    await queueRead(async () => {
      // an operation may have started, or the card may have left, while this waited its turn
      if (state.busy || state.transport !== transport) return;
      const live = wantLive ? await readLive(transport) : state.live;
      const hdr = wantLive && !slow ? await readHdr(transport, ctx) : state.hdr;
      const set = wantSettings ? await readSettings(transport, ctx) : null;
      if (state.transport !== transport) return;
      state.live = live;
      state.hdr = hdr;
      if (set) state.settings = set;
      state.liveError = wantLive && !live ? "The card didn't answer." : null;
      state.stale = false;
    });
  } catch (e) {
    if (state.transport !== transport) return;
    state.liveError = `Couldn't read the card: ${e.message || e}`;
    state.auto = false; // no use asking a card that does not answer again and again
    log(state.liveError);
  }
  paint();
}

const AUTO_MS = 2000; // never faster than once a second: every report takes time from the video
let auto = null;
let autoRunning = false;

/** The slow refresh runs while its box is ticked and a card with status is connected */
function syncAuto() {
  const want = state.auto && hasTools();
  if (want && !auto) {
    auto = setInterval(async () => {
      // Paused while anything else uses the card, and while nobody can see the page or the section
      if (state.busy || autoRunning || document.hidden || !$('tools').open) return;
      autoRunning = true;
      try {
        await refresh({ auto: true });
      } finally {
        autoRunning = false;
      }
    }, Math.max(1000, AUTO_MS));
    auto.unref?.();
  } else if (!want && auto) {
    clearInterval(auto);
    auto = null;
  }
}

const EXTREME_WARNING =
  'Extreme overclocks the card: its memory and its USB clock run faster than they were made for. ' +
  'This has only been tried on two cards, for minutes at a time.\n\n' +
  'If the picture breaks up or the card drops off USB: close the capture program, unplug the card and plug it ' +
  'back in, then set Latency to Low here and save it.\n\nSet Extreme?';

/**
 * Change one setting, or save it, as one operation: act(transport, ctx) does it and returns the
 * note to show. Whatever came of it, the settings are read again afterwards, so the controls
 * show what the card really has.
 */
async function changeSetting(name, act) {
  const item = state.settings?.items[name];
  if (state.busy || !hasTools() || !item?.shown || !item.available) return paint();
  const transport = state.transport;
  const ctx = { proto: state.status.proto, pid: state.info.board.pid };
  state.busy = 'setting';
  state.notes[name] = null;
  paint();
  try {
    await idle();
    try {
      state.notes[name] = await act(transport, ctx);
    } catch (e) {
      const text = e instanceof Refused ? `Not changed. ${e.message}` : `The card didn't take it: ${e.message || e}`;
      state.notes[name] = { kind: e instanceof Refused ? 'warn' : 'bad', text };
    }
    if (state.notes[name]) log(`${name}: ${state.notes[name].text}`);
    try {
      state.settings = await readSettings(transport, ctx);
      // also what the status lines say, open or not: a change of the latency is one of them, and
      // the note about Extreme needs the card's test result
      state.live = await readLive(transport);
      const hdr = state.settings.items.hdr;
      state.hdr = hdr.shown && hdr.available ? hdr.live : null;
      state.liveError = null;
    } catch (e) {
      // What the controls showed may not be true any more: better nothing than a guess
      state.settings = state.live = state.hdr = null;
      state.liveError = `Couldn't read the card: ${e.message || e}`;
    }
  } finally {
    state.busy = null;
    paint();
  }
  return undefined;
}

function onSetting(name) {
  const raw = Number($(`set-${name}`).value);
  const value = name === 'jack' ? jackLevel(raw < -73 ? null : raw) : raw;
  if (name === 'latency' && value === LATENCY.extreme) {
    // The control must not stay on a value the card does not have
    if (state.status?.proto < EXTREME_MIN_PROTO || !window.confirm(EXTREME_WARNING)) return paint();
  }
  return changeSetting(name, async (transport, ctx) => {
    const r = await setSetting(transport, name, value, ctx);
    if (r.ok) return null;
    return { kind: 'warn', text: `The card didn't take it. It is still set to ${valueText(name, r.live)}.` };
  });
}

function onSave(name) {
  if (!state.settings?.canSave) return paint(); // the button is off then: this card has nowhere to save to
  return changeSetting(name, async (transport, ctx) => {
    const r = await saveSetting(transport, name, ctx);
    if (!r.ok) return { kind: 'bad', text: `Not saved. ${r.why}` };
    return { kind: 'ok', text: `Saved: the card starts with ${valueText(name, r.saved)}.` };
  });
}

/**
 * A card in recovery mode cannot say which board it is, and one written as an MS2130 loses the
 * serial number an MS2131 keeps in its flash. So the page looks whether such a number is there,
 * with the reads a backup starts with, and shows a hint next to the board choice. Only a hint:
 * nothing is chosen or locked by it, and the number itself is never kept, shown or logged.
 * Without an answer there is simply no hint.
 */
async function lookAtRecoveryCard() {
  const info = state.info;
  const transport = state.transport;
  if (state.busy || !transport || info?.firmware !== 'rom' || info.s) return;
  state.busy = 'look';
  paint();
  try {
    await idle();
    const found = await looksLikeMs2131(transport, info);
    if (state.transport === transport) state.looksMs2131 = found;
    if (found) log("The card's flash holds what looks like an MS2131 serial number, so it is likely an MS2131.");
  } catch (e) {
    log(`No hint about the board: the card's flash couldn't be read (${plain(e.message || e)})`);
  } finally {
    state.busy = null;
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
    await lookAtRecoveryCard();
    await refresh();
    syncHosted(); // not awaited: the page shows the card while a download for it runs
    if (card.info.s) {
      lastResult('warn', 'This is an MS2130S or MS2131S, or their ROM loader, which this page does not support yet. ' +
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
    await idle(); // a status read that was in flight ends first
    await op({ forced: forcedBoard(), progress: (what, done, total) => progress(slot, onProgress(what, done, total)), log });
  } catch (e) {
    onError(e);
  } finally {
    stopClock();
    state.busy = null;
    paint();
  }
  if (state.stale) await refresh(); // the card restarted: what it says now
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
    if (r.empty) {
      // As the native tool: an erased flash is no backup, so nothing is saved and nothing counts
      // as one. The card can still be written: there is nothing on it to lose, and the box in
      // step 2 says so in the person's own name. A backup made earlier stays what it was.
      state.backupEmpty = true;
      progress('backup', null);
      lastResult('warn', 'The flash reads as empty (FF everywhere), so this would not be a backup. Nothing was saved.\n' +
        'There is nothing on the card to back up. To write firmware to it, tick the box in step 2.');
      return;
    }
    state.backupEmpty = false;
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
  const title = channel === 'release' ? 'Latest release' : state.hosted?.main?.tag ? 'Tested pre-release' : state.hosted?.main?.pinned ? 'Tested main build' : 'Latest main build';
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
 * 'stayed', 'back' (connected again, runs open-ms213x), 'none', 'rom'.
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
    forget(`The ${boardName} should have restarted. Press Connect to check. If it is not listed there, unplug it and plug it back in.`);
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
  // The hint of lookAtRecoveryCard(), said once more where it matters. Still the person's choice.
  const losesSerial = state.info.firmware === 'rom' && state.looksMs2131 === true && target?.pid === 0x2130;
  // A board chosen by hand against what the card itself says: said again, where it is agreed to
  const said = state.info.board && target && state.info.board !== target ? state.info.board : null;
  const ok = window.confirm(
    `Write ${name} to the ${target ? target.name : 'card'}?\n\n` +
    "This erases the card first. Don't unplug it or close this tab until the page says it's done." +
    (said ? `\n\nThe card says it is an ${said.name}. You chose ${target.name}.` +
      (said.pid === 0x2131 ? ' Writing an MS2131 as an MS2130 erases its serial number.' : '') : '') +
    (losesSerial ? "\n\nThis card's flash holds what looks like an MS2131 serial number. Writing it as an MS2130 erases that number." : ''),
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
    let r;
    try {
      r = await flash(state.transport, state.info, bytes, { ...opts, fileName: name });
    } catch (e) {
      if (e.afterErase || e.afterWrite) state.looksMs2131 = null; // the flash was erased: the hint is about what was there
      throw e;
    }
    state.looksMs2131 = null;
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
    const buildBefore = state.status?.build?.id ?? null; // of the firmware that ran during the write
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
      const buildNow = state.status?.build?.id ?? null;
      // The same build as before is right when the same build was written again, and worth a
      // look when another one was meant: the page cannot know which, so it says what it sees
      const same = buildNow !== null && buildNow === buildBefore;
      let build = '';
      if (buildNow && buildBefore && !same) build = ` It ran build ${buildBefore} before and runs build ${buildNow} now.`;
      else if (buildNow && !same) build = ` It runs build ${buildNow} now.`;
      const warn = same
        ? `The card runs build ${buildNow}, the same build as before the write. That is expected if the file is that build. ` +
          'If it should be another one, unplug the card, plug it back in and connect again to check.'
        : null;
      state.outcome = { kind: 'restarted', text: `${times}.${build}`, warn };
      if (buildNow && buildBefore) log(`Build ${buildBefore} -> build ${buildNow}`);
      if (same) lastResult('warn', `${verified}\nThe card restarted, and runs the same build as before the write (${buildNow})\n${times}`);
      else lastResult('ok', `${verified}\nThe card restarted and runs the new firmware\n${times}`);
    } else if (restart.outcome === 'none') {
      state.outcome = { kind: 'check', text: `${times}.` };
      lastResult('ok', `${verified}\nThe card should have restarted. Press Connect to check. If it is not listed there, unplug it and plug it back in.\n${times}`);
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
    await idle();
    const r = await restartAndFind(() => restartCard(state.transport, state.info));
    const replug = r.code === 3
      ? 'Write a firmware file before you unplug the card.'
      : 'To restart it, unplug the card and plug it back in.';
    state.restartNote = {
      back: { kind: 'ok', text: 'The card restarted.' },
      not: { kind: 'warn', text: `The card didn't restart. ${r.why} ${replug}` },
      stayed: { kind: 'warn', text: "The card was asked to restart, but it didn't. Unplug it and plug it back in." },
      none: { kind: 'info', text: 'The card should have restarted. Press Connect to check. If it is not listed there, unplug it and plug it back in.' },
      rom: { kind: 'warn', text: "The card came back in recovery mode: the chip didn't accept the firmware on it. " +
        'Press Connect, pick "USB Video" (Vendor: 0x534D), choose the board and write a firmware file.' },
    }[r.outcome];
    lastResult(r.outcome === 'back' ? 'ok' : 'warn', state.restartNote.text);
  } finally {
    state.busy = null;
    paint();
  }
  if (state.stale) await refresh();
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
  $('refresh').addEventListener('click', () => refresh());
  // Opening a section reads what it shows; while both are closed the card is left alone
  for (const id of ['tools', 'settings']) $(id).addEventListener('toggle', () => ($(id).open ? refresh() : undefined));
  $('auto-refresh').addEventListener('change', () => {
    state.auto = $('auto-refresh').checked;
    paint();
  });
  for (const name of SETTING_NAMES) {
    $(`set-${name}`).addEventListener('change', () => onSetting(name));
    $(`save-${name}`).addEventListener('click', () => onSave(name));
  }
  $('num-jack').addEventListener('change', () => {
    // typed level: a whole number of dB in the slider's range, anything else puts the old value back
    const text = $('num-jack').value.trim();
    const db = Number(text);
    if (text === '' || !Number.isInteger(db) || db < -73 || db > 6) return paint();
    $('set-jack').value = String(db);
    return onSetting('jack');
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
    else log(`This page offers ${[index.release && `release ${index.release.label}`, index.main && `${index.main.pinned ? 'tested ' : ''}${index.main.tag ? 'pre-release' : 'main build'} ${index.main.label}`].filter(Boolean).join(' and ')}.`);
    paint();
  });
}

start();
