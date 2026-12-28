// SPDX-License-Identifier: MIT
//
// The slow HID protocol of the MS2130 / MS2131, ported from tools/open_ms2130_flash.c of
// open-ms2130 (hid_setup, hid_check, hid_read, hid_wait_erased, hid_write).
//
// Nothing here knows about the browser. A transport is any object with
//   set(cmd, timeoutMs)   send one 8-byte feature report (Uint8Array of 8), rejects on error
//   get()                 fetch one 8-byte feature report, resolves with a Uint8Array of 8
// so the same code runs on WebHID (src/webhid.js) and on the simulated cards in tests/.

export const VID = 0x345f;
export const HEADER_LEN = 0x30;
export const PAGE = 256;
export const FLASH_LEN = 0x10000; // MS2130 / MS2131: the image and the MS2131's serial number
export const S_IMAGE_LEN = 0x18034; // MS2130S, MS2131S: header, 96 KB code, two checksums
export const BUF_LEN = 0x18100;
export const SERIAL_ADDR = 0xfc40; // MS2131 cards: their serial number, 8 bytes of 0..9

export const TIMEOUT = 2000;
export const ERASE_TIMEOUT = 15000; // the ROM erases the whole chip before it answers

export const BOARDS = Object.freeze([
  Object.freeze({ pid: 0x2130, s: false, name: 'MS2130' }),
  Object.freeze({ pid: 0x2131, s: false, name: 'MS2131' }),
  Object.freeze({ pid: 0x2132, s: true, name: 'MS2130S' }),
  Object.freeze({ pid: 0x2133, s: true, name: 'MS2131S' }),
]);

export function boardByPid(pid) {
  return BOARDS.find((b) => b.pid === pid) ?? null;
}

export function boardByName(name) {
  const n = String(name ?? '').toLowerCase();
  return BOARDS.find((b) => b.name.toLowerCase() === n) ?? null;
}

/**
 * What a USB ID is: null = not one of ours, else
 * { s, board } with board = null for a ROM loader, which can't tell which board it is on.
 */
export function findCard(vid, pid) {
  const board = vid === VID ? boardByPid(pid) : null;
  const s = board ? board.s : vid === VID;
  if (board || (vid === VID && pid === 0x0001) || (vid === 0x534d && pid === 0x2130)) return { s, board };
  return null;
}

/** An error of an operation, with a message that is ready to show. */
export class FlashError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'FlashError';
  }
}

/** A check said no. Nothing was erased or written when this is thrown. */
export class Refused extends FlashError {
  constructor(message) {
    super(message);
    this.name = 'Refused';
  }
}

function fail(what, e) {
  return new FlashError(`${what} failed: ${e?.message || e}`, { cause: e });
}

function cmd(...bytes) {
  const c = new Uint8Array(8);
  c.set(bytes);
  return c;
}

export function pageBlank(d, off = 0) {
  for (let i = 0; i < PAGE; i++) if (d[off + i] !== 0xff) return false;
  return true;
}

export class SlowProtocol {
  /**
   * @param transport see the top of this file
   * @param opts.progress (what, done, total) => void
   * @param opts.now      () => seconds, monotonic
   * @param opts.sleep    (ms) => Promise
   */
  constructor(transport, opts = {}) {
    this.t = transport;
    this.progress = opts.progress ?? (() => {});
    this.now = opts.now ?? (() => performance.now() / 1000);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async #sfrMod(sfr, clear, set) {
    await this.t.set(cmd(0xc5, sfr), TIMEOUT);
    const v = await this.t.get();
    await this.t.set(cmd(0xc6, sfr, ((v[2] & ~clear) | set) & 0xff), TIMEOUT);
  }

  /** Hand the flash pins to the SPI controller, in the order ms213x_flash uses */
  async setup() {
    try {
      await this.t.set(cmd(0xb6, 0xf0, 0x1f, 0x00), TIMEOUT);
      await this.#sfrMod(0xb0, 0x1c, 0x20);
      await this.#sfrMod(0xa0, 0x00, 0x1c);
      await this.t.set(cmd(0xb6, 0xf0, 0x1f, 0x10), TIMEOUT);
    } catch (e) {
      throw fail('Setting up the flash pins', e);
    }
  }

  #pageCmd(op, page) {
    return this.t.set(cmd(op, 1, (page >> 8) & 0xff, page & 0xff, 0, PAGE >> 8, 0), TIMEOUT);
  }

  /**
   * The first 8 bytes of the flash. Firmware that does not know the report framing of a HID
   * class driver answers every report with zeros; no image and no erased flash starts like that.
   */
  async check() {
    let v;
    try {
      await this.#pageCmd(0xf7, 0);
      await this.t.set(cmd(0xf7), TIMEOUT);
      v = await this.t.get();
    } catch (e) {
      throw fail('Reading', e);
    }
    if (v.some((b) => b !== 0)) return v;
    throw new Refused(
      'REFUSED: the card answers with zeros only. Nothing was written. open-ms2130 from before the ' +
        "report ID fix (7083cd8) can't be read or written through the browser's HID access: update it " +
        'once with open-ms2130-flash on Linux or macOS.',
    );
  }

  /** len bytes from addr (a multiple of PAGE), rounded up to whole pages. what = progress label or null. */
  async read(addr, len, what = null) {
    const pages = Math.ceil(len / PAGE);
    const buf = new Uint8Array(pages * PAGE);
    for (let p = 0; p < pages; p++) {
      try {
        await this.#pageCmd(0xf7, addr / PAGE + p);
        for (let off = 0; off < PAGE; off += 8) {
          await this.t.set(cmd(0xf7, 0, 0, 0, 0, 0, off), TIMEOUT);
          buf.set(await this.t.get(), p * PAGE + off);
        }
      } catch (e) {
        throw fail('Reading', e);
      }
      if (what) this.progress(what, p + 1, pages);
    }
    return buf;
  }

  /**
   * Stock firmware may acknowledge the erase before the flash is ready. Check
   * both ends of the firmware region, even for a short input image.
   */
  async waitErased() {
    const last = FLASH_LEN / PAGE - 1;
    const deadline = this.now() + ERASE_TIMEOUT / 1000;
    do {
      if (pageBlank(await this.read(0, PAGE)) && pageBlank(await this.read(last * PAGE, PAGE))) return;
      await this.sleep(50);
    } while (this.now() < deadline);
    throw new FlashError('Timed out waiting for the flash to erase');
  }

  /**
   * Erase everything, then write img[0..len). The header page goes last, so that a replug after
   * a break starts the ROM loader and not half an image. Blank pages are left as erased.
   * first = a page to write before all others: the one with an MS2131's serial number, which the
   * erase took and which is in no file. Written first, a break after it costs nothing.
   */
  async write(img, len, first = null) {
    const pages = Math.ceil(len / PAGE);
    const order = [];
    for (let n = 1; n <= pages; n++) order.push(n % pages);
    if (first !== null && first > 0 && first < pages) {
      order.splice(order.indexOf(first), 1);
      order.unshift(first);
    }
    try {
      await this.t.set(cmd(0xfe), ERASE_TIMEOUT);
    } catch (e) {
      throw fail('Erasing', e);
    }
    await this.waitErased();
    for (let n = 1; n <= pages; n++) {
      const p = order[n - 1];
      if (!pageBlank(img, p * PAGE)) {
        try {
          await this.#pageCmd(0xf8, p);
          for (let off = 0; off < PAGE; off += 6) {
            const c = cmd(0xf8, 0);
            c.set(img.subarray(p * PAGE + off, p * PAGE + Math.min(off + 6, PAGE)), 2);
            await this.t.set(c, TIMEOUT);
          }
        } catch (e) {
          throw fail(`At page ${p} of ${pages}: writing`, e);
        }
      }
      this.progress('Writing', n, pages);
    }
  }
}
