// SPDX-License-Identifier: MIT
//
// Starting the image in the flash without a replug ("reload"), ported from start_image() of
// tools/open_ms2130_flash.c and reload_cmd() of tools/open_ms2130_ctl.c of open-ms213x.
//
// An MS2130 or MS2131 that runs open-ms213x with status protocol >= 19 can restart through the chip's own
// flash loader: HID op A4 go 'L' 'D' -> [A4, go, result]. go = 0 only checks, go = 1 with
// result 0 starts it. The firmware leaves once the host has read that answer, the card is off
// USB for a few seconds (about 3.5 s, measured on an MS2130) and comes back with the image from the flash (or as the ROM loader
// 534d:2130 when the loader does not accept the image).
//
// Like the other protocol modules this knows nothing about the browser: a transport is any
// object with set(cmd, timeoutMs) and get() for one 8-byte feature report. What happens on USB
// afterwards (the card leaves and returns) is in src/reconnect.js.

import { HEADER_LEN, TIMEOUT } from './protocol.js';
import { imageLen } from './image.js';

const CAN_RESTART = [0x2130, 0x2131]; // not the S boards

export const OP_STATUS = 0xa1;
export const OP_RELOAD = 0xa4;
export const RELOAD_MIN_PROTO = 19; // status protocol that has the op
export const BUILD_RELOAD = 0x04; // status page 4, d4 bit 2: this build can do it
export const CATCH_ADDR = 0xf6e3; // CODE address of the hand-over catch, src/reload_catch.c
export const CATCH_CODE = Object.freeze([0x90, 0xff, 0xff, 0x74, 0x01, 0xf0, 0x80, 0xfe]);

function cmd(...bytes) {
  const c = new Uint8Array(8);
  c.set(bytes);
  return c;
}

/**
 * The reload ends in a card that hangs until a replug when the image it loads has other bytes
 * at the catch: the image of an older release, or of another board.
 * img = { d, len, s } from loadImage().
 */
export function imageHasCatch(img) {
  const n = imageLen(img.d, img.len, img.s);
  if (img.s || n < HEADER_LEN + CATCH_ADDR + CATCH_CODE.length + 4) return false;
  return CATCH_CODE.every((b, i) => img.d[HEADER_LEN + CATCH_ADDR + i] === b);
}

/**
 * One status page of open-ms213x: A1 page -> [A1, page, d0..d5].
 * Returns d0..d5, or null when the answer is not for this page (firmware without the op never
 * puts A1 in front).
 */
export async function readStatusPage(transport, page) {
  await transport.set(cmd(OP_STATUS, page), TIMEOUT);
  const v = await transport.get();
  if (v[0] !== OP_STATUS || v[1] !== page) return null;
  return v.slice(2, 8);
}

/**
 * What the running open-ms213x says about itself: null when it does not answer status pages, else
 * { proto, canReload, build }. build = { id, count, dirty } (the first 8 hex digits of the git
 * commit, the commit count, built from a changed tree) or null when the build has no git ID.
 * Nothing in these pages is a serial number.
 */
export async function readStatus(transport) {
  const info = await readStatusPage(transport, 4);
  if (!info) return null;
  const proto = info[0];
  const status = { proto, canReload: proto >= RELOAD_MIN_PROTO && (info[4] & BUILD_RELOAD) !== 0, build: null };
  if (proto >= 4 && (info[4] & 0x02)) {
    const b = await readStatusPage(transport, 11);
    if (b) {
      const id = [b[3], b[2], b[1], b[0]].map((x) => x.toString(16).padStart(2, '0')).join('');
      status.build = { id, count: b[4] | (b[5] << 8), dirty: (info[4] & 0x01) !== 0 };
    }
  }
  return status;
}

/** Why a card or an image cannot do the restart, in a sentence each */
export const WHY_NOT = Object.freeze({
  board: 'Only an MS2130 or MS2131 written as what it is can restart by itself.',
  firmware: 'Only a card that runs open-ms213x can restart by itself.',
  image: 'This firmware file is from before the restart feature, or does not have it.',
  proto: 'The firmware on the card is from before the restart feature.',
  build: 'The firmware on the card was built without the restart feature.',
  status: 'The card did not say whether it can restart by itself.',
  answer: 'The card did not answer the restart command.',
  error: 'The restart command did not get through.',
});

/** What the result codes of the op mean (RELOAD_ERR_* in src/hid_cmd.c), in a sentence each */
export const REFUSALS = Object.freeze({
  1: 'The firmware on the card cannot restart the card by itself.',
  2: 'The card did not accept the restart command.',
  3: 'The card holds no firmware, so there is nothing to start.',
  4: 'The firmware in the card cannot be started this way: it is from before the restart feature.',
  5: 'The chip is not in the right state for a restart.',
});

export function refusalText(code) {
  return REFUSALS[code] ?? `The card refused the restart (answer ${code}).`;
}

/**
 * The checks that need no report: is this an MS2130 or MS2131 that runs open-ms213x, and was
 * it written as the board it is?
 * card = { board, firmware } as identify() of src/webhid.js gives it, target = the board that was
 * written (the card's own, or the one the user chose). Returns null when it may, else a key of
 * WHY_NOT.
 */
export function cardBlocker(card, target = card?.board) {
  if (!card?.board || !CAN_RESTART.includes(card.board.pid) || target?.pid !== card.board.pid) return 'board';
  if (card.firmware !== 'open-ms2130') return 'firmware';
  return null;
}

/** The same for a status from readStatus() (null = the card did not answer) */
export function statusBlocker(status) {
  if (!status) return 'status';
  if (status.proto < RELOAD_MIN_PROTO) return 'proto';
  if (!status.canReload) return 'build';
  return null;
}

/** The op itself. Returns the result code (0 = agreed), or -1 when the answer is not for it. */
export async function reloadOp(transport, go) {
  await transport.set(cmd(OP_RELOAD, go ? 1 : 0, 0x4c, 0x44), TIMEOUT); // 'L' 'D'
  const v = await transport.get();
  if (v[0] !== OP_RELOAD || v[1] !== (go ? 1 : 0)) return -1;
  return v[2];
}

async function attempt(transport, card, target, img, checkFirst) {
  let why = cardBlocker(card, target);
  if (!why && img && !imageHasCatch(img)) why = 'image';
  if (why) return { started: false, why };
  try {
    // Asked again right before the op, as the native tool does: the answer of an earlier
    // connection says nothing about the firmware that runs now
    const page = await readStatusPage(transport, 4);
    why = statusBlocker(page ? { proto: page[0], canReload: page[0] >= RELOAD_MIN_PROTO && (page[4] & BUILD_RELOAD) !== 0 } : null);
    if (why) return { started: false, why };
    for (const go of checkFirst ? [0, 1] : [1]) {
      const code = await reloadOp(transport, go);
      if (code < 0) return { started: false, why: 'answer' };
      if (code !== 0) return { started: false, why: 'refused', code };
    }
  } catch (e) {
    return { started: false, why: 'error', message: e?.message || String(e) };
  }
  return { started: true };
}

/**
 * After a verified write: ask the running firmware to restart through the ROM's flash loader,
 * which loads the new image as a replug does. It is the OLD firmware that does this, so it must
 * be open-ms213x on an MS2130 or MS2131 and have the op, and the NEW image must have the catch.
 *
 * card   = { board, firmware } of the connected card
 * img    = { d, len, s } of the image that was just written and verified
 * opts.forced = the board the user chose, or null
 *
 * Returns { started: true } when the card agreed and its answer was read: it leaves USB now.
 * Otherwise { started: false, why, code?, message? } and nothing was asked of the card that
 * changes anything: the op is only sent when every check passed. The caller then shows the
 * replug line.
 */
export function startImage(transport, card, img, opts = {}) {
  return attempt(transport, card, opts.forced ?? card?.board, img, false);
}

/**
 * Restart a card on its own, with the image that is in its flash (restart --reload of the control
 * tool). The firmware checks that image itself; go = 0 asks first without starting anything.
 * Returns as startImage().
 */
export function restartCard(transport, card) {
  return attempt(transport, card, card?.board, null, true);
}

/** A sentence for a { started: false } result */
export function whyNotText(r) {
  if (r.why === 'refused') return refusalText(r.code);
  return WHY_NOT[r.why] ?? WHY_NOT.error;
}
