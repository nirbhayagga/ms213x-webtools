// SPDX-License-Identifier: MIT
//
// What a running open-ms213x says about its input and output, and its ordinary settings: the part
// of tools/open_ms2130_ctl.c of open-ms213x that needs no command line (read_status, print_status,
// config_op, latency_cmd, setting_cmd, jack_level_cmd). The layouts are those of
// docs/registers.md there, "USB HID Vendor Protocol": the 0xA1 status pages and op 0xA2.
//
// Reading: status pages 4, 0, 1, 3, 8, 9, 13, 15, 16 and 18, and A2 key 0 0 for each setting.
// Writing: A2 with one of the keys in SETTINGS, live or saved (key | 0x80), and nothing else.
// No register, no flash address, no EDID, no debug op, and none of the pages that hold the flash's
// unique ID (5, 6, 10), which is the card's USB serial number.
//
// Like the other protocol modules this knows nothing about the browser: a transport is any
// object with set(cmd, timeoutMs) and get() for one 8-byte feature report. The caller makes sure
// that nothing else uses the transport meanwhile (src/app.js).

import { Refused, TIMEOUT } from './protocol.js';
import { readStatusPage } from './reload.js';

export const OP_CONFIG = 0xa2;
export const CFG_SAVED = 0x80; // key | 0x80 = the saved boot default of a key (protocol >= 5)
export const UNSET = 0xff; // a saved default that was never saved: the built-in one applies
export const SAVE_TIMEOUT = 3000; // a save can erase a flash sector first
export const STORE_MIN_PROTO = 5;
export const EXTREME_MIN_PROTO = 20;
export const NATIVE_MIN_PROTO = 22; // pillarbox value 2 and status page 18, MS2130 / MS2131

export const LATENCY = Object.freeze({ tearfree: 0, low: 1, extreme: 2 });
export const SHAPE = Object.freeze({ stretch: 0, keep: 1, native: 2 }); // key 0x02, "pillarbox"
export const JACK_0DB = 0x79; // 1 dB steps
export const JACK_MIN = 0x30; // -73 dB, mute below
export const JACK_MAX = 0x7f; // +6 dB

const MS2131 = 0x2131;

/**
 * The settings this module reads and writes, in the order they are shown.
 * key = the A2 key, minProto = the status protocol that has it, pid = the one board that has it.
 * Left out on purpose: usb2, hpd and fit (testing and special set-ups), fast-sdram and fast-usb
 * (overclocks; "extreme" is the one switch for them), pattern and blank (not saved, for testing).
 */
export const SETTINGS = Object.freeze({
  latency: Object.freeze({ key: 0x01, minProto: 4, pid: null }),
  pillarbox: Object.freeze({ key: 0x02, minProto: 5, pid: null }),
  firstcopy: Object.freeze({ key: 0x06, minProto: 15, pid: null }),
  hdr: Object.freeze({ key: 0x07, minProto: 4, pid: MS2131 }),
  jack: Object.freeze({ key: 0x08, minProto: 4, pid: MS2131 }),
});

/** Why a setting is off, in a sentence each */
export const WHY_OFF = Object.freeze({
  proto: 'The firmware on the card is from before this setting.',
  unknown: "The firmware on the card doesn't have this setting.",
  jack: 'This card has no 3.5 mm output that the firmware can set.',
  extreme: 'Extreme needs newer firmware on the card.',
  native: 'Native needs newer firmware on the card.',
  store: "This card can't save settings: its flash is too small.",
  noStore: 'The firmware on the card is from before saved settings.',
});

/** What the result byte of a save means (SETTINGS_ERR_* in src/settings.c), in a sentence each */
const SAVE_ERRORS = Object.freeze({
  1: WHY_OFF.store,
  2: "The card couldn't write the setting to its flash.",
  3: "The firmware on the card can't save this setting.",
});

function cmd(...bytes) {
  const c = new Uint8Array(8);
  c.set(bytes);
  return c;
}

const le16 = (d, i) => d[i] | (d[i + 1] << 8);
const le32 = (d, i) => (d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | (d[i + 3] << 24)) >>> 0;

/**
 * The settings op: A2 key set val -> [A2, key, value, known, result].
 * Returns { value, result }, or null when the firmware does not know the key (known != 1, or
 * the answer is not for it: firmware without the op never puts A2 in front).
 */
export async function configOp(transport, key, set, val = 0) {
  await transport.set(cmd(OP_CONFIG, key, set ? 1 : 0, val), key & CFG_SAVED ? SAVE_TIMEOUT : TIMEOUT);
  const v = await transport.get();
  if (v[0] !== OP_CONFIG || v[1] !== key || v[3] !== 1) return null;
  return { value: v[2], result: v[4] };
}

/**
 * What the card sees and sends right now. Returns null when the firmware does not answer status
 * pages, else
 *   proto
 *   latency  0 | 1 | 2, or null before protocol 4
 *   input    { locked, noFrames, width, height, ticks, colour, rgbFull, bits, state }
 *   usb      { format, frame, interval, sent, streaming, screen, superSpeed }
 *            interval = the rate the host asked for (100 ns), sent = the frames per second the
 *            card's output really runs at (status page 8), or null when it does not say
 *            screen = null | 'nosignal' | 'range': what a stream shows instead of the input
 *   clocks   { sdram, tested, passed, usb }: sdram and usb are the raw values, null when the
 *            protocol does not have them
 *   picture  where the input is in the frame that goes out (status page 18, protocol >= 22):
 *            { width, height, topLeft, oneToOne }, or null when the firmware does not say
 * Every field is a number or a flag as the card gave it: the texts are made below.
 */
export async function readLive(transport) {
  const info = await readStatusPage(transport, 4);
  if (!info) return null;
  const proto = info[0];
  const page = async (n, min) => (proto >= min ? (await readStatusPage(transport, n)) ?? new Uint8Array(6) : null);
  const sig = await page(0, 0);
  const timing = await page(1, 0);
  const out = await page(3, 0);
  const timing8 = await page(8, 2);
  const peak = await page(9, 16);
  const range = await page(13, 7);
  const fit = await page(15, 11);
  const raw = await page(16, 11);
  const layout = await page(18, NATIVE_MIN_PROTO);
  const flags = sig[0];
  const locked = (flags & 0x01) !== 0;
  let width = le16(sig, 1);
  let height = le16(sig, 3);
  if (locked && raw && !width) { // a size the card does not take: what it measured
    width = le16(raw, 0);
    height = le16(raw, 2);
  }
  let latency = null;
  if (proto >= 4) latency = proto >= EXTREME_MIN_PROTO && (info[3] & 0x02) ? LATENCY.extreme : info[3] & 0x01;
  return {
    proto,
    latency,
    input: {
      locked,
      noFrames: !!fit && (fit[1] & 0x04) !== 0,
      width,
      height,
      ticks: le32(timing, 0),
      colour: sig[5],
      rgbFull: range ? (range[2] & 0x01) !== 0 : null,
      bits: range && proto >= 13 && range[3] ? range[3] : 8,
      state: fit ? fit[0] : null,
    },
    usb: {
      format: out[0],
      frame: out[1],
      interval: le32(out, 2),
      sent: sentFps(timing8),
      streaming: (flags & 0x08) !== 0,
      screen: flags & 0x10 ? (fit && fit[1] & 0x02 ? 'range' : 'nosignal') : null,
      superSpeed: (flags & 0x20) !== 0,
    },
    clocks: {
      // Everything below the two test flags, not only the bits that had a meaning when this was
      // written: a value from newer firmware then shows as itself and not as another clock
      sdram: peak ? peak[3] & 0x3f : null,
      tested: !!peak && (peak[3] & 0x40) !== 0,
      passed: !!peak && (peak[3] & 0x80) !== 0,
      usb: peak && proto >= 20 ? peak[4] : null,
    },
    picture: layout && le16(layout, 0)
      ? { width: le16(layout, 0), height: le16(layout, 2), topLeft: (layout[4] & 0x01) !== 0, oneToOne: (layout[4] & 0x02) !== 0 }
      : null,
  };
}

/**
 * The rate of the output from its timing generator: 480 MHz / (divider + 1) / (htot x vtot),
 * while the hardware path is live (status page 8, as bandwidth() of the control tool). null when
 * the page is missing or says nothing: the rate that was asked for is all there is then.
 */
function sentFps(p) {
  if (!p || !(p[5] & 0x01)) return null;
  const htot = le16(p, 1);
  const vtot = le16(p, 3);
  if (!htot || !vtot) return null;
  return 480e6 / (p[0] + 1) / (htot * vtot);
}

/** The HDR setting of an MS2131 for the status lines: 0 | 1, or null when the card has none. Nothing is asked of another board. */
export async function readHdr(transport, ctx) {
  if (settingBlocker('hdr', ctx)) return null;
  return (await configOp(transport, SETTINGS.hdr.key, false))?.value ?? null;
}

/** May this card have the setting at all? null = yes, else 'board' (not shown) or 'proto' */
export function settingBlocker(name, ctx) {
  const s = SETTINGS[name];
  if (!s) return 'board';
  if (s.pid !== null && s.pid !== ctx.pid) return 'board';
  if (ctx.proto < s.minProto) return 'proto';
  return null;
}

/**
 * Every setting of SETTINGS as the card has it now.
 * ctx = { proto, pid }: the status protocol of the firmware and the USB product ID of the board.
 * Returns { canSave, whyNoSave, items }, items[name] =
 *   { shown: false }                             not for this board: nothing was asked
 *   { shown, available: false, why }             the firmware lacks it
 *   { shown, available: true, live, saved }      saved = UNSET when nothing was saved, null when
 *                                                the firmware cannot say
 * A setting the firmware cannot have by its protocol or board is never asked for.
 */
export async function readSettings(transport, ctx) {
  let canSave = false;
  let whyNoSave = WHY_OFF.noStore;
  if (ctx.proto >= STORE_MIN_PROTO) {
    const store = await readStatusPage(transport, 12);
    canSave = !!store && store[0] !== 0;
    whyNoSave = canSave ? null : WHY_OFF.store;
  }
  const items = {};
  for (const [name, s] of Object.entries(SETTINGS)) {
    const blocker = settingBlocker(name, ctx);
    if (blocker === 'board') items[name] = { shown: false };
    else if (blocker) items[name] = { shown: true, available: false, why: WHY_OFF.proto };
    else {
      const live = await configOp(transport, s.key, false);
      if (!live) items[name] = { shown: true, available: false, why: name === 'jack' ? WHY_OFF.jack : WHY_OFF.unknown };
      else {
        const saved = ctx.proto >= STORE_MIN_PROTO ? await configOp(transport, s.key | CFG_SAVED, false) : null;
        items[name] = { shown: true, available: true, live: live.value, saved: saved ? saved.value : null };
      }
    }
  }
  return { canSave, whyNoSave, items };
}

function validValue(name, value) {
  if (!Number.isInteger(value)) return false;
  if (name === 'latency') return value >= 0 && value <= 2;
  if (name === 'jack') return value === 0 || (value >= JACK_MIN && value <= JACK_MAX);
  if (name === 'pillarbox') return value >= 0 && value <= 2;
  return value === 0 || value === 1;
}

/** Asks the card whether it knows the key, without changing anything. Throws Refused if not. */
async function knownOrRefuse(transport, name, ctx) {
  const blocker = settingBlocker(name, ctx);
  if (blocker) throw new Refused(blocker === 'proto' ? WHY_OFF.proto : WHY_OFF.unknown);
  const live = await configOp(transport, SETTINGS[name].key, false);
  if (!live) throw new Refused(name === 'jack' ? WHY_OFF.jack : WHY_OFF.unknown);
  return live.value;
}

/**
 * Set the live value of one setting. Nothing is sent that the firmware cannot take: a setting of
 * another board or a newer protocol, "extreme" before protocol 20, "native" before protocol 22
 * and a value outside the setting's range throw Refused before any report, and a key the card says it does not know
 * throws it after that one question.
 * Returns { ok, live }: live is what the card says it has now, ok whether that is what was asked.
 */
export async function setSetting(transport, name, value, ctx) {
  if (!SETTINGS[name] || !validValue(name, value)) throw new Refused('That is not a value of this setting.');
  if (name === 'latency' && value === LATENCY.extreme && ctx.proto < EXTREME_MIN_PROTO) throw new Refused(WHY_OFF.extreme);
  if (name === 'pillarbox' && value === SHAPE.native && ctx.proto < NATIVE_MIN_PROTO) throw new Refused(WHY_OFF.native);
  await knownOrRefuse(transport, name, ctx);
  const r = await configOp(transport, SETTINGS[name].key, true, value);
  if (!r) throw new Refused(WHY_OFF.unknown);
  const ok = name === 'jack' && value === 0 ? r.value < JACK_MIN : r.value === value;
  return { ok, live: r.value };
}

/**
 * Save the live value of one setting as the card's default (what --save without a value does in
 * the control tool). Returns { ok: true, saved } or { ok: false, why }; throws Refused, before
 * anything is written, when the card cannot have the setting or cannot save.
 */
export async function saveSetting(transport, name, ctx) {
  if (!SETTINGS[name]) throw new Refused('That is not a setting.');
  if (ctx.proto < STORE_MIN_PROTO) throw new Refused(WHY_OFF.noStore);
  const live = await knownOrRefuse(transport, name, ctx);
  const r = await configOp(transport, SETTINGS[name].key | CFG_SAVED, true, live);
  if (!r) return { ok: false, why: SAVE_ERRORS[3] };
  if (r.result !== 0) return { ok: false, why: SAVE_ERRORS[r.result] ?? `The card couldn't save the setting (answer ${r.result}).` };
  if (r.value !== live) return { ok: false, why: "The card didn't keep the value." };
  return { ok: true, saved: r.value };
}

// ---- Texts. A value this page has no name for is shown as the number it is. ----

const unknown = (v) => `value ${v}`;

export function latencyText(v) {
  return ['Tear-free', 'Low', 'Extreme'][v] ?? unknown(v);
}

export function onOffText(v) {
  return ['Off', 'On'][v] ?? unknown(v);
}

/** dB of a jack level, or null for mute */
export function jackDb(v) {
  return v < JACK_MIN ? null : Math.min(v, JACK_MAX) - JACK_0DB;
}

/** The jack level for a dB value: clamped to what the card takes, null = mute */
export function jackLevel(db) {
  if (db === null) return 0;
  return Math.min(JACK_MAX, Math.max(JACK_MIN, Math.round(db) + JACK_0DB));
}

export function jackText(v) {
  const db = jackDb(v);
  if (db === null) return 'Muted';
  return `${db > 0 ? '+' : ''}${db} dB`;
}

/** "Keep the picture's shape": native (protocol >= 22) puts the input 1:1 in the top-left corner */
export function shapeText(v) {
  return ['Off', 'On', 'Native'][v] ?? unknown(v);
}

export function valueText(name, v) {
  if (name === 'latency') return latencyText(v);
  if (name === 'jack') return jackText(v);
  if (name === 'pillarbox') return shapeText(v);
  return onOffText(v);
}

/** What the firmware starts with when nothing was saved (docs/registers.md, op 0xA2: "built-in default") */
export const BUILT_IN = Object.freeze({ latency: 0, pillarbox: 1, firstcopy: 1, hdr: 0, jack: JACK_MAX });

/** The value the card starts with: the saved one, or the built-in one. null when the card cannot say. */
export function startValue(name, saved) {
  if (saved === null) return null;
  return saved === UNSET ? BUILT_IN[name] : saved;
}

/** "Card starts with ...": the saved default in words, next to the control that shows the live value */
export function savedText(name, v) {
  if (v === null) return 'Default unknown';
  if (v === UNSET) return `Card starts with ${valueText(name, BUILT_IN[name])} (built in)`;
  return `Card starts with ${valueText(name, v)}`;
}

/**
 * One line about the settings (items of readSettings()): how many there are, and which are not
 * what the card starts with.
 */
export function settingsDigest(items) {
  const have = Object.entries(items).filter(([, s]) => s.shown && s.available);
  const moved = have.filter(([name, s]) => startValue(name, s.saved) !== null && s.live !== startValue(name, s.saved));
  const count = `${have.length} setting${have.length === 1 ? '' : 's'}`;
  if (!moved.length) return `${count}, all as the card starts`;
  return `${count}. Changed since the card started: ${moved.map(([name, s]) => `${SETTING_LABELS[name]} (${valueText(name, s.live)})`).join(', ')}`;
}

const SETTING_LABELS = Object.freeze({ latency: 'Latency', pillarbox: 'Picture shape', firstcopy: 'First copy', hdr: 'HDR', jack: '3.5 mm level' });

const COLOURS = ['RGB', 'YCbCr 4:2:2', 'YCbCr 4:4:4', 'YCbCr 4:2:0'];
const FORMATS = { 1: 'YUY2', 2: 'MJPEG' };
// bFrameIndex - 1 (frame_dims of the control tool): stock's 11 sizes from protocol 9 on, three
// small ones from 12 on, 2560x1440 from 14 on; four sizes before
const SIZES = [[1920, 1080], [1600, 1200], [1360, 768], [1280, 1024], [1280, 960], [1280, 720], [1024, 768], [800, 600],
  [720, 576], [720, 480], [640, 480], [640, 360], [384, 216], [320, 240], [2560, 1440]];
const OLD_SIZES = [[1920, 1080], [1280, 720], [1024, 768], [640, 480]];
// Status page 9 d3 and d4: [words, the status protocol that has the value]. 273 and 309 MHz are
// what 2560x1440 at 60 fps runs at (protocol 21); before that the same numbers meant nothing.
// From protocol 23 the fast USB bus clock is 336 MHz, for 2560x1440 at 60 fps too: value 1 is
// that, and value 2 is not sent any more.
const SDRAM_CLOCKS = { 0: ['180 MHz', 16], 1: ['210 MHz', 16], 2: ['282 MHz', 16], 3: ['unknown', 16], 4: ['273 MHz', 21] }; // 3: not locked
const USB_CLOCKS = { 0: ['250 MHz', 20], 1: ['320 MHz', 20], 2: ['309 MHz', 21] };
const USB_CLOCKS_23 = { 0: ['250 MHz', 23], 1: ['336 MHz', 23] };
const clockName = (table, v, proto) => (table[v] && proto >= table[v][1] ? table[v][0] : unknown(v));

const trim = (n, digits) => String(Number(n.toFixed(digits)));

function inputText(live) {
  const i = live.input;
  if (!i.locked) return 'No signal';
  if (i.noFrames) return 'A signal, but no picture (check the cable; a source faster than 4K at 30 Hz is too much for the card)';
  const rate = i.ticks ? ` at ${trim(24e6 / i.ticks, 2)} Hz` : '';
  const out = { 3: " (the card can't show this size)", 4: ' (too fast for the size that is sent over USB)' }[i.state] ?? '';
  return `${i.width}x${i.height}${rate}${out}`;
}

/** The colour format of the input, or null when there is no picture to have one */
function colourText(live) {
  const i = live.input;
  if (!i.locked || i.noFrames) return null;
  let colour = COLOURS[i.colour] ?? `format ${unknown(i.colour)}`;
  if (i.colour === 0 && i.rgbFull !== null) colour += i.rgbFull ? ', full range' : ', limited range';
  return `${colour}, ${i.bits}-bit`;
}

/** The rate the card sends: the real one when it says so, else the one that was asked for */
function rateOf(u) {
  const asked = u.interval ? 1e7 / u.interval : null;
  const real = u.streaming && !u.screen && u.sent ? u.sent : null;
  return { fps: real ?? asked, asked: real !== null && asked !== null && Math.abs(real - asked) > 0.5 ? asked : null };
}

function outputParts(live) {
  const u = live.usb;
  const sizes = live.proto >= 9 ? SIZES.slice(0, live.proto >= 14 ? 15 : live.proto >= 12 ? 14 : 11) : OLD_SIZES;
  const size = sizes[u.frame - 1];
  return {
    format: FORMATS[u.format] ?? `format ${unknown(u.format)}`,
    size: size ? `${size[0]}x${size[1]}` : `size ${unknown(u.frame)}`,
    ...rateOf(u),
  };
}

function sendingText(live) {
  const u = live.usb;
  const o = outputParts(live);
  const what = `${o.format} ${o.size}`;
  const rate = o.fps ? ` at ${trim(o.fps, 2)} fps${o.asked ? ` (${trim(o.asked, 2)} asked for)` : ''}` : '';
  let state = 'Not streaming';
  if (u.streaming) {
    state = { nosignal: 'Streaming the NO SIGNAL screen', range: 'Streaming the OUT OF RANGE screen' }[u.screen] ?? 'Streaming';
  }
  return `${state}: ${what}${rate}`;
}

function clocksText(live) {
  const c = live.clocks;
  if (c.sdram === null) return null;
  const parts = [`Memory ${clockName(SDRAM_CLOCKS, c.sdram, live.proto)}`];
  if (c.usb !== null) parts.push(`USB bus ${clockName(live.proto >= 23 ? USB_CLOCKS_23 : USB_CLOCKS, c.usb, live.proto)}`);
  return parts.join(', ');
}

/** Where the input is in the frame that is sent, or null without a picture or when the firmware does not say */
function pictureText(live) {
  const p = live.picture;
  if (!p || !live.input.locked) return null;
  return `${p.width}x${p.height}, ${p.topLeft ? 'in the top-left corner' : 'centred'}, ${p.oneToOne ? '1:1 (not scaled)' : 'scaled'}`;
}

/**
 * The lines of the status panel for a result of readLive():
 * { input, sending, link, latency, colour, picture, clocks }. colour is null without a picture,
 * picture and clocks when the firmware does not say.
 */
export function statusLines(live) {
  return {
    input: inputText(live),
    sending: sendingText(live),
    link: live.usb.superSpeed ? 'USB 3 (SuperSpeed)' : 'USB 2 (High-Speed)',
    latency: live.latency === null ? 'Low (fixed in this firmware)' : latencyText(live.latency),
    colour: colourText(live),
    picture: pictureText(live),
    clocks: clocksText(live),
  };
}

/**
 * The same in one line, for the closed section:
 * "2560x1440 at 60 Hz in · YUY2 2560x1440 at 30 fps out · USB 3 · Low latency"
 */
export function statusDigest(live) {
  const i = live.input;
  const u = live.usb;
  let input = 'No signal';
  if (i.locked && i.noFrames) input = 'A signal without a picture';
  else if (i.locked) input = `${i.width}x${i.height}${i.ticks ? ` at ${trim(24e6 / i.ticks, 2)} Hz` : ''} in`;
  let output = 'Not streaming';
  if (u.streaming && u.screen) output = u.screen === 'range' ? 'OUT OF RANGE screen out' : 'NO SIGNAL screen out';
  else if (u.streaming) {
    const o = outputParts(live);
    output = `${o.format} ${o.size}${o.fps ? ` at ${trim(o.fps, 2)} fps` : ''} out`;
  }
  const latency = live.latency === null ? 'Low' : latencyText(live.latency);
  return [input, output, u.superSpeed ? 'USB 3' : 'USB 2', `${latency} latency`].join(' · ');
}

/** What to tell a person whose card is set to "extreme" about the memory test, or null */
export function extremeNote(live) {
  if (live?.latency !== LATENCY.extreme || live.clocks.sdram === null) return null;
  if (!live.clocks.tested) {
    return 'The fast memory clock is only used after a test when the card starts. Save Extreme as the default, then restart the card.';
  }
  if (!live.clocks.passed) return "This card's memory didn't pass the test for the fast clock, so that part stays off.";
  return null;
}
