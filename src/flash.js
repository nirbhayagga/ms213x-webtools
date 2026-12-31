// SPDX-License-Identifier: MIT
//
// The three operations of the page: backup, verify and flash. Ported from main() and
// keep_serial() of tools/open_ms2130_flash.c of open-ms213x, for its "HID only" build.
// looksLikeMs2131() is the page's own: a look at a card in the ROM loader, which cannot say
// which board it is.
// Pure logic over a transport (see src/protocol.js); nothing here touches the browser.
//
// Every operation takes
//   transport         set(cmd, timeoutMs) / get()
//   card              { s, board } from findCard(); board = null for a ROM loader
//   opts.forced       a board from BOARDS that the user chose, or null
//   opts.progress     (what, done, total) => void
//   opts.log          (line) => void
//   opts.now, opts.sleep   for tests
// and throws Refused (nothing was erased) or FlashError.
//
// No message made here contains a serial number.

import { FLASH_LEN, PAGE, SERIAL_ADDR, SlowProtocol, FlashError, Refused } from './protocol.js';
import { imageLen, loadImage, checkTarget } from './image.js';

const MS2131 = 0x2131;

function refuseS(card) {
  if (card.s) {
    throw new Refused(
      'REFUSED: this is an MS2130S or MS2131S, or their ROM loader, which this page does not support yet. Nothing was ' +
        'written. Use open-ms2130-flash on Linux or macOS for it.',
    );
  }
}

/** Set up the pins and make sure the card can really be read through this transport. */
async function begin(transport, card, opts) {
  const proto = new SlowProtocol(transport, opts);
  await proto.setup();
  const first = await proto.check();
  // Not in the native tool. A card that runs firmware has booted from a flash that starts with
  // 3C C3; if that is not what comes back, reports are being framed wrongly (an ID byte too many
  // or too few), and no backup, compare or write could be trusted. All 0xFF is fine too: that is
  // a card left plugged in after a write that broke off, still running the old firmware from RAM.
  const header = first[0] === 0x3c && first[1] === 0xc3;
  if (card.board && !header && !first.every((b) => b === 0xff)) {
    throw new Refused(
      'REFUSED: the card runs firmware, but its flash does not read back as starting with an image header. ' +
        'The reports between this browser and the card are probably framed wrongly. Nothing was written.',
    );
  }
  return proto;
}

/** Are the 8 bytes at d[at] what an MS2131 keeps as its serial number: each 0..9? */
function isSerial(d, at) {
  for (let i = 0; i < 8; i++) if (d[at + i] > 9) return false;
  return true;
}

/**
 * Use the destination serial for both programming and verification. Stock firmware
 * erases it, while open firmware restores it before accepting any pages.
 */
async function keepSerial(proto, img, log) {
  const off = SERIAL_ADDR % PAGE;
  const p = await proto.read(SERIAL_ADDR - off, PAGE);
  if (!isSerial(p, off)) {
    // A break after a stock firmware's erase leaves that. Only a backup of this card has the number then
    if (img.len >= SERIAL_ADDR + 8 && isSerial(img.d, SERIAL_ADDR)) {
      log('This card has no serial number in its flash. Writing the one in the file.');
    } else {
      log('This card has no serial number in its flash, so there is none to keep. ' +
        'If it had one, writing your backup of this card puts it back.');
    }
    return false;
  }
  if (imageLen(img.d, img.len, img.s) > SERIAL_ADDR) {
    throw new Refused("REFUSED: the firmware overlaps the card's serial number");
  }
  img.d.set(p.subarray(off, off + 8), SERIAL_ADDR);
  if (img.len < SERIAL_ADDR + 8) img.len = SERIAL_ADDR + 8;
  log("Keeping the card's serial number");
  return true;
}

function compare(got, img, target, verifyOnly) {
  let i = 0;
  while (i < img.len && got[i] === img.d[i]) i++;
  if (i === img.len) {
    return {
      ok: true,
      message: 'Verified: the flash matches the image' + (verifyOnly ? '' : '\nUnplug and replug the card to start it'),
    };
  }
  if (target.pid === MS2131 && i >= SERIAL_ADDR && i < SERIAL_ADDR + 8) {
    return { ok: false, at: SERIAL_ADDR, message: 'DIFFERENT: MS2131 serial number' };
  }
  const hex = (v, n) => v.toString(16).padStart(n, '0');
  return {
    ok: false,
    at: i,
    flashByte: got[i],
    imageByte: img.d[i],
    message: `DIFFERENT at 0x${hex(i, 5)}: flash ${hex(got[i], 2)}, image ${hex(img.d[i], 2)}`,
  };
}

/**
 * Does the flash of a card in the ROM loader hold what looks like an MS2131's serial number?
 * The loader cannot say which board it is on, and a card written as an MS2130 loses that number.
 * Only the reads a backup starts with: the pin set-up, the first bytes, and the one page the
 * number is in. Nothing is written. Returns true or false and never the number itself.
 * True for eight digits with erased flash after them.
 * Throws Refused or FlashError like the operations; the caller then has no hint to give.
 */
export async function looksLikeMs2131(transport, card, opts = {}) {
  refuseS(card);
  if (card.board) throw new Refused('REFUSED: only a card in the ROM loader needs this look.');
  const proto = await begin(transport, card, opts);
  const off = SERIAL_ADDR % PAGE;
  const p = await proto.read(SERIAL_ADDR - off, PAGE);
  // Erased flash after the number, as on every MS2131 seen so far: no image reaches that far, and
  // it keeps zero fill or other data on an MS2130 from looking like a number
  for (let i = 8; i < 16; i++) if (p[off + i] !== 0xff) return false;
  return isSerial(p, off);
}

/**
 * Read the whole firmware region (64 KiB, on an MS2131 with its serial number).
 * Returns { data, valid, empty, readSeconds }; valid = it holds a bootable image, empty = every
 * byte is 0xFF: an erased flash, which the native tool does not save ("this would not be a backup").
 */
export async function backup(transport, card, opts = {}) {
  const now = opts.now ?? (() => performance.now() / 1000);
  refuseS(card);
  const proto = await begin(transport, card, opts);
  const t0 = now();
  const data = (await proto.read(0, FLASH_LEN, 'Reading')).subarray(0, FLASH_LEN);
  return { data, valid: imageLen(data, FLASH_LEN, false) !== 0, empty: data.every((b) => b === 0xff), readSeconds: now() - t0 };
}

/**
 * Only compare the flash with an image file, byte for byte.
 * Returns { ok, message, at?, flashByte?, imageByte?, readSeconds }.
 */
export async function verify(transport, card, fileBytes, opts = {}) {
  const now = opts.now ?? (() => performance.now() / 1000);
  const log = opts.log ?? (() => {});
  const img = loadImage(fileBytes, opts.fileName);
  const { board: target, warning } = checkTarget(card, img, opts.forced ?? null);
  refuseS(card);
  if (warning) log(warning);
  const proto = await begin(transport, card, opts);
  const t0 = now();
  const got = await proto.read(0, img.len, 'Reading');
  return { ...compare(got, img, target, true), readSeconds: now() - t0 };
}

/**
 * Check, erase, write (an MS2131's serial number first, the header page last), read back and compare.
 * Returns { ok, message, keptSerial, writeSeconds, readSeconds, ... } once the flash was read
 * back; ok = false means it was written but does not match.
 * A FlashError with .afterErase = true means the write itself broke off: the card may have no
 * valid image, and starts the ROM loader on the next replug.
 * An error with .afterWrite = true means the write went through and the read-back broke off.
 */
export async function flash(transport, card, fileBytes, opts = {}) {
  const now = opts.now ?? (() => performance.now() / 1000);
  const log = opts.log ?? (() => {});
  // Every check before anything is erased
  const img = loadImage(fileBytes, opts.fileName);
  const { board: target, warning } = checkTarget(card, img, opts.forced ?? null);
  refuseS(card);
  if (warning) log(warning);
  const proto = await begin(transport, card, opts);
  const keptSerial = target.pid === MS2131 ? await keepSerial(proto, img, log) : false;

  const t0 = now();
  try {
    // The serial number's page first on every MS2131, as in the native tool: also when the number
    // comes from the file (a backup written to a card that lost its own), so that a break later
    // in the write cannot cost it again. A page that is blank is skipped anyway.
    await proto.write(img.d, img.len, target.pid === MS2131 ? Math.floor(SERIAL_ADDR / PAGE) : null);
  } catch (e) {
    const err = new FlashError(
      `${e.message}\nThe card may have no valid image now. Leave it plugged in and try again.`,
      { cause: e },
    );
    err.afterErase = true;
    throw err;
  }
  const t1 = now();
  let got;
  try {
    got = await proto.read(0, img.len, 'Reading');
  } catch (e) {
    // The image was written; only reading it back broke off. The page must not say that
    // nothing was written.
    if (e && typeof e === 'object') e.afterWrite = true;
    throw e;
  }
  return {
    ...compare(got, img, target, false),
    keptSerial,
    writeSeconds: t1 - t0,
    readSeconds: now() - t1,
  };
}
