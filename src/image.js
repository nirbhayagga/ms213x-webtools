// SPDX-License-Identifier: MIT
//
// Firmware image checks, ported from tools/open_ms2130_flash.c of open-ms213x
// (image_len, image_pid, load_image, check_target). Pure functions, no I/O.

import { VID, HEADER_LEN, FLASH_LEN, S_IMAGE_LEN, BUF_LEN, boardByPid, Refused } from './protocol.js';

/**
 * Why the len bytes at d are not an image, or null when they are.
 * Layout: 3C C3, code length (big endian) at 2, header up to 0x30, the code, then a 16-bit sum
 * of the header bytes 2..0x2F without 0x0C..0x0F, then a 16-bit sum of the code.
 */
export function imageProblem(d, len, s) {
  if (len < HEADER_LEN + 4) return 'too short';
  if (d[0] !== 0x3c || d[1] !== 0xc3) return 'it does not start with 3C C3';
  // A header and two checksums with nothing between them pass both sums (all of it can be zero)
  if (!s && !(d[2] | d[3])) return 'the header says that there is no code';
  const n = s ? S_IMAGE_LEN : HEADER_LEN + ((d[2] << 8) | d[3]) + 4;
  if (n > len) return `the header says ${n} bytes, the file has ${len}`;
  let h = 0;
  let c = 0;
  for (let i = 2; i < HEADER_LEN; i++) if (i < 0x0c || i > 0x0f) h = (h + d[i]) & 0xffff;
  for (let i = HEADER_LEN; i < n - 4; i++) c = (c + d[i]) & 0xffff;
  if (d[n - 4] !== h >> 8 || d[n - 3] !== (h & 0xff)) return 'the header checksum is wrong';
  if (d[n - 2] !== c >> 8 || d[n - 1] !== (c & 0xff)) return 'the code checksum is wrong';
  return null;
}

/** Length of the image at d (which has len bytes), 0 = bad header, length or checksums */
export function imageLen(d, len, s) {
  if (imageProblem(d, len, s)) return 0;
  return s ? S_IMAGE_LEN : HEADER_LEN + ((d[2] << 8) | d[3]) + 4;
}

/** The product ID in the image's USB device descriptors, 0 = none, or more than one */
export function imagePid(d, len) {
  let pid = 0;
  for (let i = 0; i + 18 <= len; i++) {
    if (d[i] !== 18 || d[i + 1] !== 1 || (d[i + 3] !== 2 && d[i + 3] !== 3) || (d[i + 7] !== 9 && d[i + 7] !== 64) ||
        (d[i + 8] | (d[i + 9] << 8)) !== VID || d[i + 17] !== 1) continue;
    const v = d[i + 10] | (d[i + 11] << 8);
    if (pid && pid !== v) return 0;
    pid = v;
  }
  return pid;
}

/**
 * Check the bytes of an image file.
 * Returns { d, len, s, pid }: d is the file padded with 0xFF to BUF_LEN, len the file's length,
 * s = an MS2130S image, pid = the USB product ID found in it or 0.
 * Throws Refused with the reason otherwise.
 */
export function loadImage(bytes, name = 'The file') {
  const d = new Uint8Array(BUF_LEN).fill(0xff);
  const len = Math.min(bytes.length, BUF_LEN);
  d.set(bytes.subarray(0, len));
  const s = len === S_IMAGE_LEN;
  if (!s && len > FLASH_LEN) throw new Refused(`${name}: not the size of a firmware image`);
  const problem = imageProblem(d, len, s);
  if (problem) {
    throw new Refused(`${name}: not a firmware image, or damaged (header, length or checksums): ${problem}`);
  }
  return { d, len, s, pid: imagePid(d, imageLen(d, len, s)) };
}

/**
 * May this image go on this card? card = { s, board } from findCard, forced = the board the
 * user names (the -b of the native tool), or null.
 * Returns { board, warning }, or throws Refused with the reason.
 */
export function checkTarget(card, image, forced = null) {
  const ib = boardByPid(image.pid);
  const b = forced ?? card.board;
  const hex = (v) => v.toString(16).padStart(4, '0');

  if (image.pid && !ib) {
    throw new Refused(`REFUSED: the image is for ${hex(VID)}:${hex(image.pid)}, which this tool does not know`);
  }
  if (!b) {
    throw new Refused(
      'REFUSED: the ROM loader does not say which board this is. Read the marking on the chip ' +
        `or the card's label, then choose the board (${card.s ? 'MS2130S or MS2131S' : 'MS2130 or MS2131'}).`,
    );
  }
  if (card.s !== b.s || image.s !== b.s || (ib && ib !== b)) {
    const imageFor = ib ? ib.name : image.s ? 'MS2130S or MS2131S' : 'MS2130 or MS2131';
    const cardIs = card.s !== b.s ? (card.s ? 'MS2130S or MS2131S' : 'MS2130 or MS2131') : b.name;
    throw new Refused(`REFUSED: the image is for the ${imageFor}, the card is an ${cardIs}. Nothing was written.`);
  }
  if (!ib && !forced) {
    throw new Refused(
      'REFUSED: the image does not say which board it is for. If you are sure that it is for the ' +
        `${b.name}, choose the board yourself.`,
    );
  }
  const warning = card.board && card.board !== b
    ? `WARNING: the card says it is an ${card.board.name}. Going on because you chose ${b.name}.`
    : null;
  return { board: b, warning };
}
