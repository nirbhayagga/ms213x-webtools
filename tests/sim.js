// SPDX-License-Identifier: MIT
//
// Simulated cards for the tests, after tests/flash_tool_test.c of open-ms213x: a flash array,
// the HID ops of the slow protocol, and in front of it a HIDDevice as WebHID gives one, which
// plays the HID class driver (a report must fit the card's report descriptor).

export const VID = 0x345f;
export const SERIAL_ADDR = 0xfc40;
export const CATCH_ADDR = 0xf6e3; // the hand-over catch a restart needs, as a CODE address
export const CATCH_CODE = [0x90, 0xff, 0xff, 0x74, 0x01, 0xf0, 0x80, 0xfe];

function domError(name, message) {
  const e = new Error(message);
  e.name = name;
  return e;
}

/**
 * kind:
 *   'open'   open-ms213x: report ID 1, keeps the MS2131 serial number over an erase
 *   'stock'  stock firmware of the MS2130 / MS2131: no report ID, an erase takes the serial too
 *   'old'    open-ms213x from before the report ID fix: declares ID 1, answers zeros
 * A card whose flash has no header page starts as the ROM loader 534d:2130 (no report ID)
 * after replug(), whatever kind it is.
 *
 * open-ms213x also answers status pages (A1) and, from status protocol 19 on an MS2131, the
 * restart through the ROM's flash loader (A4 go 'L' 'D', hid_handle_reload in src/hid_cmd.c):
 *   proto         the status protocol version it reports (page 4 d0)
 *   reload        page 4 d4 bit 2, "this build can restart"; default: on an MS2130 and an MS2131
 *   ff10          the register the firmware looks at; anything but 2 gives result 5
 *   reloadResult  null = decide as the firmware does, else answer with this result code
 *   returns       what a restart ends in: 'firmware' (as replug()), 'rom' (the loader did not
 *                 accept the image), 'never' (off USB for good), 'stays' (it does not leave)
 * A card on a SimHid leaves and comes back there; without one it just stops answering.
 *
 * open-ms213x also answers the status pages of the status panel and the settings op (A2 key set
 * val -> [A2, key, value, known, result], hid_handle_config in src/hid_cmd.c), as far as its
 * status protocol and its board have them. Stock firmware and the ROM loader answer none of it.
 *   signal      what is on HDMI IN: null = nothing, else { w, h, hz, colour, rgbFull, bits,
 *               noFrames, state, rawW, rawH }
 *   stream      what the host committed: { format, frame, fps, on, screen, sent, timing }
 *               (screen = 'nosignal' or 'range' while a stream shows that instead of the input;
 *               sent = the rate the output really runs at when that is not fps; timing: false =
 *               status page 8 says nothing)
 *   superSpeed  the USB link
 *   cfg         the live settings by key; saved: the saved ones (a key that is missing = 0xFF).
 *               Key 0x02 (pillarbox) takes 2 = native from protocol 22 on; before, 2 acts as 1
 *   store       status page 12 d0: 0 = the flash is too small to save, 1 = empty, 2 = loaded
 *   codec       an MS2131 with the jack codec (key 0x08 is known)
 *   saveResult  the result byte of the next saves (0 = they work)
 *   sdramClock, usbClock, sdramTest  status page 9 d3 (clock value, test flags 0x40 / 0x80) and
 *               d4. Left out, they are what the firmware would run at (video_want_fast in
 *               src/video_want.c): 210 and 250 MHz, and from protocol 21 on 273 MHz (value 4)
 *               while a 2560x1440 YUY2 stream of more than 40 fps runs on USB 3 from an input of
 *               about 41 to 61 Hz, with the USB bus at 309 MHz (value 2; from protocol 23: 336 MHz, value 1) for inputs above 52 Hz
 *   stuck       live keys that answer but keep their value, like a setting the card turns down
 *   picture     status page 18 (protocol >= 22): { w, h, topLeft, oneToOne }. Left out, it is the
 *               input's size, in the top-left corner and 1:1 with the native layout, else centred
 *               and scaled (the real firmware works the size out from the output too)
 *   nextBuild   the build ID the card reports after its next start, for a write of another build
 * configOps lists every A2 report that arrived as [key, set, val], pagesRead every status page that
 * was asked for, and unanswered counts the reports that arrived while the answer of the one before
 * was still unread.
 */
export class SimCard {
  constructor({ pid = 0x2130, kind = 'open', rom = false, proto = 19, reload = pid === 0x2130 || pid === 0x2131, ff10 = 2,
    reloadResult = null, returns = 'firmware', signal = { w: 1920, h: 1080, hz: 60, colour: 0, rgbFull: true, bits: 8 },
    stream = {}, superSpeed = true, cfg = {}, saved = {}, store = 2, codec = pid === 0x2131, saveResult = 0,
    sdramClock = null, usbClock = null, sdramTest = 0, stuck = [], picture = null, nextBuild = null } = {}) {
    this.boardPid = pid;
    this.kind = kind;
    this.rom = rom;
    this.proto = proto;
    this.reload = reload;
    this.ff10 = ff10;
    this.reloadResult = reloadResult;
    this.returns = returns;
    this.build = { id: 0x6bff1cea, count: 412 };
    this.signal = signal;
    this.stream = { format: 1, frame: 1, fps: 60, on: false, screen: null, ...stream };
    this.superSpeed = superSpeed;
    this.cfg = { 0x01: 0, 0x02: 1, 0x06: 1, 0x07: 0, 0x08: 0x7f, ...cfg };
    this.saved = { ...saved };
    this.store = store;
    this.codec = codec;
    this.saveResult = saveResult;
    this.sdramClock = sdramClock;
    this.usbClock = usbClock;
    this.sdramTest = sdramTest;
    this.stuck = stuck;
    this.picture = picture;
    this.nextBuild = nextBuild;
    this.configOps = [];
    this.pagesRead = new Set(); // every status page that was asked for
    this.unanswered = 0;
    this.awaited = false; // an answer is waiting to be read
    this.statusReads = 0;
    this.reloadOps = []; // the go byte of every A4 report that arrived, whatever came of it
    this.armed = false; // agreed to restart; leaves when the answer has been read
    this.restarts = 0;
    this.bus = null; // the SimHid this card is plugged into
    this.flash = new Uint8Array(0x20000).fill(0x55);
    this.resp = new Uint8Array(8);
    this.pageBuf = new Uint8Array(256);
    this.pageNo = 0;
    this.pagePos = 0;
    this.erases = 0;
    this.writes = 0;
    this.programmed = []; // page numbers, in the order they were written
    this.breakAt = 0; // the cable is pulled when this many pages have been written (0 = never)
    this.busy = 0; // the last page reads as not yet erased this many times
    this.early = 0; // pages programmed while the erase was still busy
    this.unplugged = false;
    this.badReports = 0; // reports the class driver refused
    this.replyWithId = false; // receiveFeatureReport puts the report ID in front, as some browsers do
  }

  get vid() { return this.rom ? 0x534d : VID; }
  get pid() { return this.rom ? 0x2130 : this.boardPid; }
  get s() { return !this.rom && (this.boardPid === 0x2132 || this.boardPid === 0x2133 || this.boardPid === 1); }
  /** What the report descriptor declares */
  get reportId() { return this.rom ? 0 : this.s || this.kind === 'open' || this.kind === 'old' ? 1 : 0; }
  get keepsSerial() { return !this.rom && this.kind === 'open'; }

  /** Put an image in the flash as if it had been written and booted */
  load(bytes) {
    this.flash.fill(0xff);
    this.flash.set(bytes);
    return this;
  }

  untouched() { return this.erases === 0 && this.writes === 0; }

  /** Unplug and plug in again: the ROM loader starts unless there is a header page */
  replug() {
    this.unplugged = false;
    this.rom = !(this.flash[0] === 0x3c && this.flash[1] === 0xc3);
    if (this.nextBuild !== null && !this.rom) {
      this.build = { ...this.build, id: this.nextBuild };
      this.nextBuild = null;
    }
    this.resp.fill(0);
    this.pagePos = 0;
    this.awaited = false;
    return this;
  }

  #erase() {
    const serial = this.flash.slice(SERIAL_ADDR, SERIAL_ADDR + 8);
    this.flash.fill(0xff);
    if (this.keepsSerial) this.flash.set(serial, SERIAL_ADDR);
    this.erases++;
  }

  #program(page, d) {
    if (this.busy) this.early++;
    if (this.breakAt && this.writes === this.breakAt) {
      this.unplugged = true;
      throw domError('NotAllowedError', 'Failed to write the feature report.');
    }
    for (let i = 0; i < 256; i++) this.flash[page * 256 + i] &= d[i];
    this.writes++;
    this.programmed.push(page);
  }

  /** What the firmware would answer to A4 go 'L' 'D' (reload_check) */
  #reloadCheck(d) {
    if (this.reloadResult !== null) return this.reloadResult;
    if (d[1] > 1 || d[2] !== 0x4c || d[3] !== 0x44) return 2;
    if (!this.reload) return 1;
    if (this.ff10 !== 2) return 5;
    if (this.flash[0] !== 0x3c || this.flash[1] !== 0xc3) return 3;
    if (((this.flash[2] << 8) | this.flash[3]) < CATCH_ADDR + CATCH_CODE.length) return 4;
    for (let i = 0; i < CATCH_CODE.length; i++) if (this.flash[0x30 + CATCH_ADDR + i] !== CATCH_CODE[i]) return 4;
    return 0;
  }

  /** Status pages 0, 1, 3, 8, 9, 12, 13, 15, 16 and 18 (the 0xA1 pages in src/hid_cmd.c), d0..d5 into p */
  #statusPage(page, p) {
    const sig = this.signal;
    const st = this.stream;
    const le = (at, v, n) => { for (let i = 0; i < n; i++) p[at + i] = (v >>> (8 * i)) & 0xff; };
    const state = sig ? sig.state ?? 1 : 0;
    if (page === 0) {
      p[0] = (sig ? 0x07 : 0) | (st.on ? 0x08 : 0) | (st.on && st.screen ? 0x10 : 0) | (this.superSpeed ? 0x20 : 0) |
        (this.cfg[0x02] ? 0x80 : 0);
      if (sig && state !== 3 && !sig.noFrames) { le(1, sig.w, 2); le(3, sig.h, 2); }
      p[5] = sig ? sig.colour ?? 0 : 0;
    } else if (page === 1) {
      le(0, sig?.hz ? Math.round(24e6 / sig.hz) : 0, 4);
    } else if (page === 3) {
      p[0] = st.format;
      p[1] = st.frame;
      le(2, st.fps ? Math.round(1e7 / st.fps) : 0, 4);
    } else if (page === 8 && this.proto >= 2 && st.timing !== false) {
      // output fps = 480 MHz / (divider + 1) / (htot x vtot), live while a stream shows the input
      p[0] = 3;
      le(1, 2000, 2);
      le(3, Math.round(60000 / (st.sent ?? st.fps ?? 60)), 2);
      p[5] = st.on && !st.screen ? 1 : 0;
    } else if (page === 9) {
      const hz = sig?.hz ?? 0;
      const is60 = this.proto >= 21 && st.on && st.frame === 15 && st.format === 1 && st.fps > 40 && this.superSpeed &&
        hz > 40.7 && hz < 61;
      if (this.proto >= 16) p[3] = (this.sdramClock ?? (is60 ? 4 : 1)) | this.sdramTest;
      if (this.proto >= 20) p[4] = this.usbClock ?? (is60 && hz > 52 ? (this.proto >= 23 ? 1 : 2) : 0);
    } else if (page === 12 && this.proto >= 5) {
      p[0] = this.store;
      p[3] = this.saved[0x01] ?? 0xff;
      p[4] = this.saved[0x02] ?? 0xff;
      p[5] = this.store ? 0x14 : 0x10;
    } else if (page === 13 && this.proto >= 7) {
      p[0] = 2;
      p[2] = sig?.rgbFull ? 1 : 0;
      if (this.proto >= 13) p[3] = sig?.bits ?? 8;
    } else if (page === 15 && this.proto >= 11) {
      p[0] = state;
      p[1] = 0x01 | (st.on && st.screen === 'range' ? 0x02 : 0) | (sig?.noFrames ? 0x04 : 0);
      le(2, sig?.w ?? 0, 2);
    } else if (page === 16 && this.proto >= 11) {
      le(0, sig?.rawW ?? sig?.w ?? 0, 2);
      le(2, sig?.rawH ?? sig?.h ?? 0, 2);
    } else if (page === 18 && this.proto >= 22) {
      const native = this.cfg[0x02] === 2;
      const pic = this.picture ?? (sig ? { w: sig.w, h: sig.h, topLeft: native, oneToOne: native } : null);
      if (pic) {
        le(0, pic.w, 2);
        le(2, pic.h, 2);
        p[4] = (pic.topLeft ? 0x01 : 0) | (pic.oneToOne ? 0x02 : 0);
      }
      p[5] = this.cfg[0x02];
    }
  }

  /**
   * The settings this simulation has: latency, pillarbox, first-copy (protocol >= 15) and, on an
   * MS2131, HDR and the jack level (with a codec), each live and saved. Every other key answers
   * "not known", which the real firmware does not for all of them: a test that sees one of those
   * in configOps has found a report the page must not send.
   */
  #configOp(d) {
    const [, key, set, val] = d;
    this.configOps.push([key, set, val]);
    this.resp.fill(0);
    this.resp[0] = 0xa2;
    this.resp[1] = key;
    const live = key & 0x7f;
    const ms2131 = this.boardPid === 0x2131;
    const has = live === 0x01 || live === 0x02 || (live === 0x06 && this.proto >= 15) || (ms2131 && (live === 0x07 || live === 0x08));
    if (!has || (key & 0x80 && this.proto < 5)) return;
    this.resp[3] = 1;
    if (key & 0x80) {
      if (set) {
        if (!this.store) this.resp[4] = 1;
        else if (this.saveResult) this.resp[4] = this.saveResult;
        else if (val === 0xff) delete this.saved[live];
        else this.saved[live] = live === 0x08 || (live === 0x01 && val === 2) || (live === 0x02 && val === 2 && this.proto >= 22) ? val : val ? 1 : 0;
      }
      this.resp[2] = this.saved[live] ?? 0xff;
      return;
    }
    if (set && !this.stuck.includes(live)) {
      if (live === 0x01) this.cfg[live] = val === 2 && this.proto >= 20 ? 2 : val ? 1 : 0;
      else if (live === 0x08) this.cfg[live] = Math.min(val, 0x7f);
      else if (live === 0x02) this.cfg[live] = val === 2 && this.proto >= 22 ? 2 : val ? 1 : 0; // native: protocol >= 22, else as 1
      else this.cfg[live] = val ? 1 : 0;
    }
    this.resp[2] = this.cfg[live];
    if (live === 0x08) this.resp[3] = this.codec ? 1 : 0;
  }

  /** The ops only open-ms213x has: status pages, settings and the restart */
  #openOp(d) {
    if (d[0] === 0xa1) {
      this.statusReads++;
      this.pagesRead.add(d[1]);
      this.resp.fill(0);
      this.resp[0] = 0xa1;
      this.resp[1] = d[1];
      if (d[1] === 4) {
        this.resp[2] = this.proto;
        this.resp[3] = 18;
        this.resp[5] = (this.cfg[0x01] ? 0x01 : 0) | (this.proto >= 20 && this.cfg[0x01] === 2 ? 0x02 : 0);
        this.resp[6] = 0x02 | (this.reload ? 0x04 : 0);
      } else if (d[1] === 11) {
        for (let i = 0; i < 4; i++) this.resp[2 + i] = (this.build.id >>> (8 * i)) & 0xff;
        this.resp[6] = this.build.count & 0xff;
        this.resp[7] = this.build.count >> 8;
      } else {
        this.#statusPage(d[1], this.resp.subarray(2));
      }
      return;
    }
    if (d[0] === 0xa2) return this.#configOp(d);
    if (this.proto < 19) return; // firmware from before the op leaves the last answer as it is
    const r = this.#reloadCheck(d);
    this.resp.fill(0);
    this.resp[0] = 0xa4;
    this.resp[1] = d[1];
    this.resp[2] = r;
    if (r === 0 && d[1] === 1) this.armed = true;
  }

  /** The host has read the answer: the restart runs */
  #leave() {
    this.armed = false;
    this.restarts++;
    if (this.returns === 'stays') return;
    this.unplugged = true;
    this.bus?.left(this);
  }

  /** SET_REPORT(feature) with the bytes that go over the wire */
  setReport(wire) {
    if (this.unplugged) throw domError('NotAllowedError', 'Failed to write the feature report.');
    if (this.kind === 'old' && !this.rom) return; // takes the ID for the op code
    const id = this.reportId;
    if (wire.length !== 8 + id || (id && wire[0] !== 1)) throw domError('NotAllowedError', 'Failed to write the feature report.');
    const d = wire.subarray(id);
    // A second report replaces an answer that was not read yet: two users of the card at once
    if (this.awaited) this.unanswered++;
    this.awaited = [0xa1, 0xa2, 0xa4, 0xb5, 0xc5].includes(d[0]) || (d[0] === 0xf7 && !d[1]);
    this.armed = false; // any other SET_REPORT before the answer is read calls a restart off
    if (d[0] === 0xa4) this.reloadOps.push(d[1]);
    if (this.kind === 'open' && !this.rom && !this.s && (d[0] === 0xa1 || d[0] === 0xa2 || d[0] === 0xa4)) return this.#openOp(d);
    if (d[0] === 0xfe) {
      this.#erase();
      if (this.busy) this.flash[0xffff] = 0; // first page blank, last page still busy
    }
    if ((d[0] === 0xf7 || d[0] === 0xf8) && d[1]) {
      this.pageNo = (d[2] << 8) | d[3];
      this.pagePos = 0;
      if (d[0] === 0xf7) {
        if (this.pageNo === 255 && this.busy && !--this.busy) this.flash[0xffff] = 0xff;
        this.pageBuf.set(this.flash.subarray(this.pageNo * 256, this.pageNo * 256 + 256));
      }
    } else if (d[0] === 0xf7) {
      this.resp.set(this.pageBuf.subarray(d[6], d[6] + 8));
    } else if (d[0] === 0xf8) {
      for (let i = 2; i < 8 && this.pagePos < 256; i++) this.pageBuf[this.pagePos++] = d[i];
      if (this.pagePos === 256) {
        this.pagePos = 257; // one program per page command
        this.#program(this.pageNo, this.pageBuf);
      }
    }
  }

  /** GET_REPORT(feature): the bytes that come over the wire */
  getReport() {
    if (this.unplugged) throw domError('NotAllowedError', 'Failed to receive the feature report.');
    const id = this.reportId;
    const wire = new Uint8Array(8 + id);
    if (this.kind === 'old' && !this.rom) return wire;
    wire[0] = id;
    wire.set(this.resp, id);
    this.awaited = false;
    if (this.armed) this.#leave();
    return wire;
  }

  /** A new connection to the card, as navigator.hid.requestDevice() would return it */
  hidDevice() {
    return new SimHidDevice(this);
  }
}

/** The part of WebHID's HIDDevice that src/webhid.js uses */
export class SimHidDevice {
  constructor(card) {
    this.card = card;
    this.vendorId = card.vid;
    this.productId = card.pid;
    this.productName = 'simulated';
    this.opened = false;
    this.gone = false; // the card has left USB since: this object is dead, as a HIDDevice is
    this.reportId = card.reportId;
    this.collections = [{
      usagePage: 0xff00,
      usage: 1,
      type: 1,
      children: [],
      inputReports: [],
      outputReports: [],
      featureReports: [{ reportId: this.reportId, items: [{ reportSize: 8, reportCount: 8 }] }],
    }];
  }

  async open() {
    if (this.gone) throw domError('NotFoundError', 'The device is not connected.');
    this.opened = true;
  }
  async close() { this.opened = false; }

  // As a HID class driver: refuse what does not fit the descriptor, and leave a report ID of 0
  // off the wire
  async sendFeatureReport(reportId, data) {
    if (!this.opened) throw domError('InvalidStateError', 'The device must be opened first.');
    if (this.gone) throw domError('NotAllowedError', 'Failed to write the feature report.');
    const d = new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength);
    if (reportId !== this.reportId || d.length !== 8) {
      this.card.badReports++;
      throw domError('NotAllowedError', 'Failed to write the feature report.');
    }
    const wire = this.reportId ? Uint8Array.of(reportId, ...d) : d;
    this.card.setReport(wire);
  }

  async receiveFeatureReport(reportId) {
    if (!this.opened) throw domError('InvalidStateError', 'The device must be opened first.');
    if (this.gone) throw domError('NotAllowedError', 'Failed to receive the feature report.');
    if (reportId !== this.reportId) {
      this.card.badReports++;
      throw domError('NotAllowedError', 'Failed to receive the feature report.');
    }
    const wire = this.card.getReport();
    const out = this.reportId && !this.card.replyWithId ? wire.subarray(1) : wire;
    return new DataView(out.buffer, out.byteOffset, out.byteLength);
  }
}

/**
 * A stand-in for navigator.hid: the devices the page has permission for, the chooser, and the
 * connect / disconnect events, on a clock the test moves with advance() (or with sleep(), which
 * the code under test gets as its sleep).
 *
 *   keepsPermission  the permission for a card survives its restart, as Chromium keeps it for a
 *                    device with a USB serial number. false: the card that comes back is only
 *                    reachable through the chooser again
 *   romPermitted     the same for a card that comes back as the ROM loader (another USB ID)
 *   events           false: no connect / disconnect events arrive, only getDevices() changes
 *   leaveMs, backMs  when a restarting card leaves USB and when it is back, after its answer
 *   realTime         the card leaves and returns by real timers instead of advance(), for code
 *                    that waits with its own clock (the page)
 */
export class SimHid {
  constructor({ keepsPermission = true, romPermitted = false, events = true, leaveMs = 300, backMs = 2200,
    realTime = false } = {}) {
    Object.assign(this, { keepsPermission, romPermitted, events, leaveMs, backMs, realTime });
    this.ms = 0;
    this.present = []; // { card, device, permitted }
    this.listeners = { connect: new Set(), disconnect: new Set() };
    this.timers = [];
    this.choosers = 0;
    this.now = () => this.ms;
    this.sleep = async (ms) => this.advance(ms);
  }

  /** Plug a card in. permitted = the user already picked it in the chooser. Returns its device. */
  plug(card, permitted = true) {
    card.bus = this;
    const entry = { card, device: card.hidDevice(), permitted };
    this.present.push(entry);
    if (permitted) this.#fire('connect', entry.device);
    return entry.device;
  }

  async getDevices() {
    return this.present.filter((e) => e.permitted).map((e) => e.device);
  }

  /** The chooser: the user picks the first card that is plugged in */
  async requestDevice() {
    this.choosers++;
    const entry = this.present[0];
    if (!entry) return [];
    entry.permitted = true;
    return [entry.device];
  }

  addEventListener(type, fn) { this.listeners[type]?.add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  listening() { return this.listeners.connect.size + this.listeners.disconnect.size; }

  #fire(type, device) {
    if (this.events) for (const fn of [...this.listeners[type]]) fn({ type, device });
  }

  /** A card agreed to restart (SimCard calls this): it is silent now, then off USB, then back */
  left(card) {
    const entry = this.present.find((e) => e.card === card);
    if (!entry) return;
    this.#later(this.leaveMs, () => {
      this.present.splice(this.present.indexOf(entry), 1);
      entry.device.gone = true;
      entry.device.opened = false;
      if (entry.permitted) this.#fire('disconnect', entry.device);
    });
    if (card.returns === 'never') return;
    this.#later(this.backMs, () => {
      card.replug();
      if (card.returns === 'rom') card.rom = true;
      const back = { card, device: card.hidDevice(), permitted: card.rom ? this.romPermitted : this.keepsPermission };
      this.present.push(back);
      if (back.permitted) this.#fire('connect', back.device);
    });
  }

  #later(delay, run) {
    if (this.realTime) setTimeout(run, delay);
    else this.timers.push({ at: this.ms + delay, run });
  }

  advance(ms) {
    this.ms += ms;
    for (const t of this.timers.filter((x) => x.at <= this.ms).sort((a, b) => a.at - b.at)) {
      this.timers.splice(this.timers.indexOf(t), 1);
      t.run();
    }
  }
}

/** A small seeded generator, so that a failing test fails the same way every time */
function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x & 0xff;
  };
}

/**
 * A test image: header, random code with a blank stretch and, for pid != 0, two USB device
 * descriptors with that product ID, then both checksums. s = an MS2130S image.
 */
export function makeImage(pid, { s = false, codeLen = s ? 0x18000 : 0xd0a2, seed = 1, withCatch = false } = {}) {
  if (withCatch && codeLen < CATCH_ADDR + CATCH_CODE.length) codeLen = 0xf700; // the code must reach past it
  const n = 0x30 + codeLen;
  const file = new Uint8Array(n + 4).fill(0xff);
  const next = rng(seed);
  for (let i = 0x30; i < n; i++) file[i] = next();
  // Random bytes must not look like a device descriptor by accident
  for (let i = 0x30; i + 1 < n; i++) if (file[i] === 18 && file[i + 1] === 1) file[i + 1] = 2;
  file.fill(0xff, 0x800, 0xa00); // blank pages in between
  file[0] = 0x3c; file[1] = 0xc3;
  file[2] = s ? 0x80 : codeLen >> 8; file[3] = codeLen & 0xff;
  file[8] = 0x80; file[9] = file[10] = file[11] = 0;
  if (withCatch) file.set(CATCH_CODE, 0x30 + CATCH_ADDR);
  if (pid) {
    const dev = [18, 1, 0, 2, 0xef, 2, 1, 64, 0x5f, 0x34, pid & 0xff, pid >> 8, 0, 0x21, 1, 2, 3, 1];
    file.set(dev, 0x1234);
    dev[3] = 3; dev[7] = 9;
    file.set(dev, 0x1246);
  }
  fixChecksums(file, s);
  return file;
}

/** Recompute both checksums of an image whose code ends 4 bytes before the end of the array */
export function fixChecksums(file) {
  const n = file.length - 4;
  let h = 0;
  let c = 0;
  for (let i = 2; i < 0x30; i++) if (i < 0x0c || i > 0x0f) h += file[i];
  for (let i = 0x30; i < n; i++) c += file[i];
  file[n] = (h >> 8) & 0xff; file[n + 1] = h & 0xff; file[n + 2] = (c >> 8) & 0xff; file[n + 3] = c & 0xff;
  return file;
}

/** A clock that jumps 5 s on every look, so that the erase timeout needs no waiting */
export function fastClock() {
  let seconds = 0;
  return { now: () => (seconds += 5), sleep: async () => {} };
}
