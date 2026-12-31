// SPDX-License-Identifier: MIT
// src/status.js on its own: the status pages and the settings op against simulated cards with
// status protocol 18, 19, 20, 21 and 22, on both boards, and against stock firmware and
// the ROM loader, which answer none of it.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Refused, TIMEOUT } from '../src/protocol.js';
import { identify, WebHidTransport } from '../src/webhid.js';
import {
  readLive, readHdr, readSettings, setSetting, saveSetting, configOp, statusLines, statusDigest, settingsDigest, extremeNote,
  settingBlocker, startValue, BUILT_IN,
  latencyText, onOffText, jackText, jackDb, jackLevel, valueText, savedText,
  SETTINGS, LATENCY, SHAPE, NATIVE_MIN_PROTO, UNSET, CFG_SAVED, SAVE_TIMEOUT, WHY_OFF, JACK_0DB, JACK_MIN, JACK_MAX,
} from '../src/status.js';
import { SimCard } from './sim.js';

const PROTOS = [18, 19, 20, 21];
const BOARDS = [0x2130, 0x2131];

/** A connection to a simulated card, with every report that is sent written down */
async function connect(opts) {
  const card = opts instanceof SimCard ? opts : new SimCard(opts);
  const device = card.hidDevice();
  await device.open();
  const transport = new WebHidTransport(device, identify(device).shape);
  const sent = [];
  const set = transport.set.bind(transport);
  transport.set = (cmd, timeoutMs) => { sent.push({ cmd: [...cmd], timeoutMs }); return set(cmd, timeoutMs); };
  return { card, transport, sent, ctx: { proto: card.proto, pid: card.boardPid } };
}

const sets = (card) => card.configOps.filter(([, set]) => set);

test('what the card sees and sends, for every protocol and both boards', async () => {
  for (const proto of PROTOS) {
    for (const pid of BOARDS) {
      const c = await connect({ pid, proto, signal: { w: 2560, h: 1440, hz: 59.95, colour: 0, rgbFull: true, bits: 8 },
        stream: { on: true, frame: 15, fps: 30 } });
      const live = await readLive(c.transport);
      const lines = statusLines(live);
      const what = `protocol ${proto}, ${pid.toString(16)}`;
      assert.equal(live.proto, proto, what);
      assert.equal(lines.input, '2560x1440 at 59.95 Hz', what);
      assert.equal(lines.colour, 'RGB, full range, 8-bit', what);
      assert.equal(statusDigest(live), '2560x1440 at 59.95 Hz in · YUY2 2560x1440 at 30 fps out · USB 3 · Tear-free latency', what);
      assert.equal(lines.sending, 'Streaming: YUY2 2560x1440 at 30 fps', what);
      assert.equal(lines.link, 'USB 3 (SuperSpeed)', what);
      assert.equal(lines.latency, 'Tear-free', what);
      // the clocks: the memory one from protocol 16, the USB one from 20. A 30 fps stream runs
      // at the same ones in 21
      assert.equal(lines.clocks, { 18: 'Memory 210 MHz', 19: 'Memory 210 MHz', 20: 'Memory 210 MHz, USB bus 250 MHz',
        21: 'Memory 210 MHz, USB bus 250 MHz' }[proto], what);
      assert.equal(c.card.unanswered, 0);
      assert.equal(c.card.configOps.length, 0, 'reading the status sets nothing');
      // never the pages with the flash's unique ID, which is the USB serial number
      assert.deepEqual([...c.card.pagesRead].sort((a, b) => a - b), [0, 1, 3, 4, 8, 9, 13, 15, 16], what);
      assert.ok(c.sent.every((r) => r.cmd[0] === 0xa1));
    }
  }
});

test('the input and colour lines: no signal, no picture, out of range, colour formats', async () => {
  const lines = async (signal, over = {}) => statusLines(await readLive((await connect({ pid: 0x2131, proto: 20, signal, ...over })).transport));
  const both = async (signal) => { const l = await lines(signal); return [l.input, l.colour]; };
  assert.deepEqual(await both(null), ['No signal', null]);
  assert.deepEqual(await both({ w: 1920, h: 1080, hz: 60, colour: 0, rgbFull: false }), ['1920x1080 at 60 Hz', 'RGB, limited range, 8-bit']);
  assert.deepEqual(await both({ w: 3840, h: 2160, hz: 30, colour: 2, bits: 10 }), ['3840x2160 at 30 Hz', 'YCbCr 4:4:4, 10-bit']);
  assert.deepEqual(await both({ w: 1920, h: 1080, hz: 50, colour: 1 }), ['1920x1080 at 50 Hz', 'YCbCr 4:2:2, 8-bit']);
  assert.deepEqual(await both({ w: 3840, h: 2160, hz: 60, colour: 3 }), ['3840x2160 at 60 Hz', 'YCbCr 4:2:0, 8-bit']);
  const none = await both({ w: 3840, h: 2160, hz: 60, noFrames: true });
  assert.match(none[0], /^A signal, but no picture/);
  assert.equal(none[1], null);
  // a size the card does not take: page 0 has no size, page 16 has what was measured
  assert.equal((await lines({ w: 1234, h: 567, hz: 60, colour: 0, rgbFull: true, state: 3 })).input, "1234x567 at 60 Hz (the card can't show this size)");
  assert.match((await lines({ w: 1920, h: 1080, hz: 120, colour: 0, rgbFull: true, state: 4 })).input, /\(too fast for the size that is sent over USB\)$/);
  // a colour format and a rate this page does not know: shown as what they are
  assert.deepEqual(await both({ w: 1920, h: 1080, hz: 0, colour: 7 }), ['1920x1080', 'format value 7, 8-bit']);
});

test('the USB line: format, size, the rate that is really sent, streaming or not', async () => {
  const live = async (over) => readLive((await connect({ pid: 0x2130, proto: 21, ...over })).transport);
  const lines = async (over) => statusLines(await live(over));
  assert.equal((await lines({})).sending, 'Not streaming: YUY2 1920x1080 at 60 fps');
  assert.equal((await lines({ stream: { on: true, format: 2, frame: 6, fps: 60 } })).sending, 'Streaming: MJPEG 1280x720 at 60 fps');
  assert.equal((await lines({ stream: { on: true, screen: 'nosignal' }, signal: null })).sending, 'Streaming the NO SIGNAL screen: YUY2 1920x1080 at 60 fps');
  assert.equal((await lines({ stream: { on: true, screen: 'range' } })).sending, 'Streaming the OUT OF RANGE screen: YUY2 1920x1080 at 60 fps');
  assert.equal((await lines({ stream: { fps: 29.97 } })).sending, 'Not streaming: YUY2 1920x1080 at 29.97 fps');
  assert.equal((await lines({ superSpeed: false })).link, 'USB 2 (High-Speed)');
  // the card sends another rate than was asked for: the real one, and what was asked
  assert.equal((await lines({ stream: { on: true, frame: 15, fps: 60, sent: 30 } })).sending, 'Streaming: YUY2 2560x1440 at 30 fps (60 asked for)');
  assert.equal((await lines({ stream: { on: true, frame: 15, fps: 30, sent: 25 } })).sending, 'Streaming: YUY2 2560x1440 at 25 fps (30 asked for)');
  // the same rate, give or take what the timing can express: one number
  assert.equal((await lines({ stream: { on: true, fps: 59.94 } })).sending, 'Streaming: YUY2 1920x1080 at 59.94 fps');
  const near = await live({ stream: { on: true, fps: 60, sent: 59.8 } });
  assert.ok(Math.abs(near.usb.sent - 59.8) < 0.1);
  assert.equal(statusLines(near).sending, `Streaming: YUY2 1920x1080 at ${String(Number(near.usb.sent.toFixed(2)))} fps`);
  // page 8 says nothing (no live path, zeros, or firmware without it): the rate that was asked for
  assert.equal((await live({ stream: { on: true, fps: 60, sent: 30, timing: false } })).usb.sent, null);
  assert.equal((await lines({ stream: { on: true, fps: 60, sent: 30, timing: false } })).sending, 'Streaming: YUY2 1920x1080 at 60 fps');
  assert.equal((await live({ stream: { on: false, fps: 60, sent: 30 } })).usb.sent, null);
  assert.equal((await lines({ stream: { on: false, fps: 60, sent: 30 } })).sending, 'Not streaming: YUY2 1920x1080 at 60 fps');
  const noPage = { ...(await live({ stream: { on: true, fps: 50 } })) };
  assert.equal(statusLines({ ...noPage, usb: { ...noPage.usb, sent: null } }).sending, 'Streaming: YUY2 1920x1080 at 50 fps');
  // a format and a size from newer firmware
  assert.equal((await lines({ stream: { format: 3, frame: 16, fps: 0 } })).sending, 'Not streaming: format value 3 size value 16');
  // 2560x1440 is size 15 from protocol 14 on; firmware from before does not have it
  const old = statusLines({ ...(await readLive((await connect({ proto: 18, stream: { frame: 15 } })).transport)), proto: 13 });
  assert.equal(old.sending, 'Not streaming: YUY2 size value 15 at 60 fps');
});

test('the one line of the closed section: input, output, link, latency, each from its own field', async () => {
  const digest = async (over) => statusDigest(await readLive((await connect({ pid: 0x2131, proto: 21, ...over })).transport));
  assert.equal(await digest({}), '1920x1080 at 60 Hz in · Not streaming · USB 3 · Tear-free latency');
  assert.equal(await digest({ signal: null }), 'No signal · Not streaming · USB 3 · Tear-free latency');
  // input and output are different sizes and rates here, so one cannot stand in for the other
  assert.equal(await digest({ signal: { w: 3840, h: 2160, hz: 30, colour: 2 }, stream: { on: true, format: 2, frame: 6, fps: 60, sent: 30 },
    superSpeed: false, cfg: { 0x01: 1 } }), '3840x2160 at 30 Hz in · MJPEG 1280x720 at 30 fps out · USB 2 · Low latency');
  assert.equal(await digest({ stream: { on: true, frame: 15, fps: 60 }, cfg: { 0x01: 2 } }),
    '1920x1080 at 60 Hz in · YUY2 2560x1440 at 60 fps out · USB 3 · Extreme latency');
  assert.equal(await digest({ signal: null, stream: { on: true, screen: 'nosignal' } }), 'No signal · NO SIGNAL screen out · USB 3 · Tear-free latency');
  assert.equal(await digest({ stream: { on: true, screen: 'range' } }), '1920x1080 at 60 Hz in · OUT OF RANGE screen out · USB 3 · Tear-free latency');
  assert.match(await digest({ signal: { w: 3840, h: 2160, hz: 60, noFrames: true } }), /^A signal without a picture · /);
  // the settings line: how many, and which are not what the card starts with
  const items = async (over) => { const c = await connect({ pid: 0x2131, proto: 20, ...over }); return (await readSettings(c.transport, c.ctx)).items; };
  assert.equal(settingsDigest(await items({})), '5 settings, all as the card starts');
  assert.equal(settingsDigest(await items({ pid: 0x2130 })), '3 settings, all as the card starts');
  assert.equal(settingsDigest(await items({ cfg: { 0x01: 1 } })), '5 settings. Changed since the card started: Latency (Low)');
  assert.equal(settingsDigest(await items({ cfg: { 0x01: 1 }, saved: { 0x01: 1 } })), '5 settings, all as the card starts');
  assert.equal(settingsDigest(await items({ cfg: { 0x02: 0, 0x08: 0x65 }, saved: { 0x01: 1 } })),
    '5 settings. Changed since the card started: Latency (Tear-free), Picture shape (Off), 3.5 mm level (-20 dB)');
  assert.equal(settingsDigest(await items({ codec: false })), '4 settings, all as the card starts');
  assert.deepEqual(BUILT_IN, { latency: 0, pillarbox: 1, firstcopy: 1, hdr: 0, jack: 0x7f });
  assert.equal(startValue('pillarbox', UNSET), 1);
  assert.equal(startValue('pillarbox', 0), 0);
  assert.equal(startValue('pillarbox', null), null);
  // HDR for the status lines: asked of an MS2131 only
  const a = await connect({ pid: 0x2131, proto: 20, cfg: { 0x07: 1 } });
  assert.equal(await readHdr(a.transport, a.ctx), 1);
  assert.deepEqual(a.card.configOps, [[0x07, 0, 0]]);
  const b = await connect({ pid: 0x2130, proto: 20 });
  assert.equal(await readHdr(b.transport, b.ctx), null);
  assert.equal(b.sent.length, 0);
});

test('the latency line and the clocks, with values newer firmware may send', async () => {
  for (const [value, text] of [[0, 'Tear-free'], [1, 'Low'], [2, 'Extreme']]) {
    const live = await readLive((await connect({ pid: 0x2131, proto: 20, cfg: { 0x01: value } })).transport);
    assert.equal(live.latency, value);
    assert.equal(statusLines(live).latency, text);
  }
  assert.equal(latencyText(LATENCY.extreme), 'Extreme');
  assert.notEqual(latencyText(LATENCY.extreme), latencyText(LATENCY.low));
  assert.equal(latencyText(3), 'value 3');
  assert.equal(onOffText(1), 'On');
  assert.equal(onOffText(0), 'Off');
  assert.equal(onOffText(9), 'value 9');
  // 2560x1440 at 60 fps (protocol 21) raises both clocks while it streams, in every latency
  // setting; from a 50 Hz input only the memory clock; a 30 fps stream and older firmware not
  const clocks = async (proto, fps, hz, over = {}) => statusLines(await readLive((await connect({ pid: 0x2130, proto,
    signal: { w: 2560, h: 1440, hz, colour: 0, rgbFull: true }, stream: { on: true, frame: 15, fps }, ...over })).transport)).clocks;
  assert.equal(await clocks(21, 60, 60), 'Memory 273 MHz, USB bus 309 MHz');
  assert.equal(await clocks(21, 60, 59.95, { cfg: { 0x01: 1 } }), 'Memory 273 MHz, USB bus 309 MHz');
  assert.equal(await clocks(21, 50, 60), 'Memory 273 MHz, USB bus 309 MHz');
  assert.equal(await clocks(21, 50, 50), 'Memory 273 MHz, USB bus 250 MHz');
  assert.equal(await clocks(21, 30, 60), 'Memory 210 MHz, USB bus 250 MHz');
  assert.equal(await clocks(21, 60, 60, { superSpeed: false }), 'Memory 210 MHz, USB bus 250 MHz');
  assert.equal(await clocks(21, 60, 60, { stream: { on: false, frame: 15, fps: 60 } }), 'Memory 210 MHz, USB bus 250 MHz');
  assert.equal(await clocks(20, 60, 60), 'Memory 210 MHz, USB bus 250 MHz');
  assert.equal(await clocks(21, 30, 60, { sdramClock: 2, usbClock: 1, sdramTest: 0xc0 }), 'Memory 282 MHz, USB bus 320 MHz');
  // protocol 23: the fast USB bus clock is 336 MHz, for 2560x1440 at 60 fps and for Extreme
  assert.equal(await clocks(23, 60, 60), 'Memory 273 MHz, USB bus 336 MHz');
  assert.equal(await clocks(23, 50, 50), 'Memory 273 MHz, USB bus 250 MHz');
  assert.equal(await clocks(23, 30, 60, { sdramClock: 2, usbClock: 1, sdramTest: 0xc0 }), 'Memory 282 MHz, USB bus 336 MHz');
  assert.equal(await clocks(23, 30, 60, { usbClock: 2 }), 'Memory 210 MHz, USB bus value 2', 'not sent any more: a number');
  assert.equal(await clocks(22, 60, 60), 'Memory 273 MHz, USB bus 309 MHz');
  // the two new numbers had no meaning before protocol 21: there they are numbers
  assert.equal(await clocks(20, 30, 60, { sdramClock: 4, usbClock: 2 }), 'Memory value 4, USB bus value 2');
  // every value the two clock bytes can have, on every protocol: a line, never a crash, and a
  // value without a name is shown as its number and not as some clock
  const base = { 0: '180 MHz', 1: '210 MHz', 2: '282 MHz', 3: 'unknown' };
  for (const proto of [16, ...PROTOS, 22, 23, 255]) {
    const names = proto >= 21 ? { ...base, 4: '273 MHz' } : base;
    const usbNames = proto >= 23 ? { 0: '250 MHz', 1: '336 MHz' }
      : proto >= 21 ? { 0: '250 MHz', 1: '320 MHz', 2: '309 MHz' } : { 0: '250 MHz', 1: '320 MHz' };
    for (let v = 0; v < 256; v++) {
      const c = await connect({ pid: 0x2131, proto: 20, sdramClock: v & 0x3f, sdramTest: v & 0xc0, usbClock: v });
      const live = await readLive(c.transport);
      // as readLive() gives it for that protocol: no USB bus clock before 20
      const text = statusLines({ ...live, proto, clocks: { ...live.clocks, usb: proto >= 20 ? live.clocks.usb : null } }).clocks;
      assert.equal(typeof text, 'string');
      assert.ok(text.startsWith(`Memory ${names[v & 0x3f] ?? `value ${v & 0x3f}`}`), `${v}: ${text}`);
      if (proto >= 20) assert.ok(text.endsWith(`USB bus ${usbNames[v] ?? `value ${v}`}`), `${v}: ${text}`);
      else assert.ok(!text.includes('USB bus'), `${v}: ${text}`);
      assert.equal(live.clocks.tested, (v & 0x40) !== 0);
      assert.equal(live.clocks.passed, (v & 0x80) !== 0);
    }
  }
  // firmware from before the clocks has no such line
  const c = await connect({ proto: 18 });
  assert.equal(statusLines({ ...(await readLive(c.transport)), clocks: { sdram: null, tested: false, passed: false, usb: null } }).clocks, null);
  // extreme and the memory test at boot
  const live = (cfg, sdramTest) => connect({ proto: 20, cfg, sdramTest }).then((x) => readLive(x.transport));
  assert.match(extremeNote(await live({ 0x01: 2 }, 0)), /Save Extreme as the default, then restart the card/);
  assert.match(extremeNote(await live({ 0x01: 2 }, 0x40)), /didn't pass the test/);
  assert.equal(extremeNote(await live({ 0x01: 2 }, 0xc0)), null);
  assert.equal(extremeNote(await live({ 0x01: 1 }, 0)), null);
  assert.equal(extremeNote(null), null);
});

test('pages of random bytes make lines, not errors', async () => {
  let x = 12345;
  const next = () => { x = (x * 1103515245 + 12345) >>> 0; return (x >>> 16) & 0xff; };
  for (let n = 0; n < 500; n++) {
    let page = 0;
    const transport = {
      set: async (cmd) => { page = cmd[1]; },
      get: async () => Uint8Array.of(0xa1, page, next(), next(), next(), next(), next(), next()),
    };
    const lines = statusLines(await readLive(transport));
    const live = await readLive(transport);
    assert.equal(typeof statusDigest(live), 'string');
    assert.ok(!/undefined|NaN|null|Infinity/.test(statusDigest(live)), statusDigest(live));
    for (const line of [lines.input, lines.sending, lines.link, lines.latency]) assert.equal(typeof line, 'string');
    assert.ok(lines.colour === null || typeof lines.colour === 'string');
    assert.ok(lines.clocks === null || typeof lines.clocks === 'string');
    assert.ok(!/undefined|NaN|Infinity/.test(Object.values(lines).join(' ')), JSON.stringify(lines));
    assert.ok(!/null/.test([lines.input, lines.sending, lines.link, lines.latency].join(' ')), JSON.stringify(lines));
  }
});

test('stock firmware and the ROM loader answer none of it', async () => {
  for (const opts of [{ pid: 0x2131, kind: 'stock' }, { pid: 0x2130, kind: 'stock' }, { rom: true }]) {
    const c = await connect(opts);
    assert.equal(await readLive(c.transport), null);
    assert.equal(await configOp(c.transport, SETTINGS.latency.key, false), null);
    await assert.rejects(setSetting(c.transport, 'latency', 1, { proto: 20, pid: 0x2131 }), Refused);
    await assert.rejects(saveSetting(c.transport, 'latency', { proto: 20, pid: 0x2131 }), Refused);
    assert.ok(c.sent.every((r) => r.cmd[2] === 0), 'asked, but never told to set anything');
    assert.ok(c.card.untouched());
  }
});

test('the settings of each board and protocol, and nothing asked that the card cannot have', async () => {
  for (const proto of PROTOS) {
    const a = await connect({ pid: 0x2130, proto });
    const s = await readSettings(a.transport, a.ctx);
    assert.equal(s.canSave, true);
    assert.deepEqual(s.items.latency, { shown: true, available: true, live: 0, saved: UNSET });
    assert.deepEqual(s.items.pillarbox, { shown: true, available: true, live: 1, saved: UNSET });
    assert.deepEqual(s.items.firstcopy, { shown: true, available: true, live: 1, saved: UNSET });
    // an MS2130 has no HDMI OUT and no jack: not shown, and not even asked
    assert.deepEqual(s.items.hdr, { shown: false });
    assert.deepEqual(s.items.jack, { shown: false });
    assert.ok(a.card.configOps.every(([key]) => ![0x07, 0x08, 0x87, 0x88].includes(key)));

    const b = await connect({ pid: 0x2131, proto, cfg: { 0x07: 1, 0x08: 0x65 }, saved: { 0x01: 1, 0x88: 0x79 } });
    const t = await readSettings(b.transport, b.ctx);
    assert.deepEqual(t.items.latency, { shown: true, available: true, live: 0, saved: 1 });
    assert.deepEqual(t.items.hdr, { shown: true, available: true, live: 1, saved: UNSET });
    assert.deepEqual(t.items.jack, { shown: true, available: true, live: 0x65, saved: UNSET });
    for (const c of [a, b]) {
      assert.equal(sets(c.card).length, 0, 'reading sets nothing');
      assert.equal(c.card.unanswered, 0);
      // only the keys of SETTINGS, live or saved
      const keys = Object.values(SETTINGS).flatMap((x) => [x.key, x.key | CFG_SAVED]);
      assert.ok(c.card.configOps.every(([key]) => keys.includes(key)));
      assert.ok(c.sent.every((r) => r.cmd[0] === 0xa2 || (r.cmd[0] === 0xa1 && r.cmd[1] === 12)));
    }
  }
  // an MS2131 card without the jack codec: there, with the reason
  const bare = await connect({ pid: 0x2131, proto: 20, codec: false });
  assert.deepEqual((await readSettings(bare.transport, bare.ctx)).items.jack, { shown: true, available: false, why: WHY_OFF.jack });
  // firmware from before a setting: off with the reason, and the key is never sent
  const old = await connect({ pid: 0x2131, proto: 18 });
  const s = await readSettings(old.transport, { proto: 14, pid: 0x2131 });
  assert.deepEqual(s.items.firstcopy, { shown: true, available: false, why: WHY_OFF.proto });
  assert.ok(old.card.configOps.every(([key]) => (key & 0x7f) !== 0x06));
  assert.equal(settingBlocker('firstcopy', { proto: 14, pid: 0x2131 }), 'proto');
  assert.equal(settingBlocker('firstcopy', { proto: 15, pid: 0x2131 }), null);
  assert.equal(settingBlocker('hdr', { proto: 20, pid: 0x2130 }), 'board');
  assert.equal(settingBlocker('jack', { proto: 20, pid: 0x2130 }), 'board');
  assert.equal(settingBlocker('hdr', { proto: 20, pid: 0x2131 }), null);
  assert.equal(settingBlocker('fast-usb', { proto: 20, pid: 0x2131 }), 'board', 'not a setting of this page');
  // firmware from before saved settings, and a flash that is too small for them
  const none = await connect({ pid: 0x2130, proto: 18 });
  const n = await readSettings(none.transport, { proto: 4, pid: 0x2130 });
  assert.equal(n.canSave, false);
  assert.equal(n.whyNoSave, WHY_OFF.noStore);
  assert.equal(n.items.latency.saved, null);
  assert.ok(none.card.configOps.every(([key]) => !(key & CFG_SAVED)));
  const small = await connect({ pid: 0x2130, proto: 20, store: 0 });
  const m = await readSettings(small.transport, small.ctx);
  assert.equal(m.canSave, false);
  assert.equal(m.whyNoSave, WHY_OFF.store);
});

test('setting a value: the card has it afterwards, live only', async () => {
  for (const proto of PROTOS) {
    const c = await connect({ pid: 0x2131, proto });
    assert.deepEqual(await setSetting(c.transport, 'latency', LATENCY.low, c.ctx), { ok: true, live: 1 });
    assert.equal(c.card.cfg[0x01], 1);
    assert.deepEqual(await setSetting(c.transport, 'pillarbox', 0, c.ctx), { ok: true, live: 0 });
    assert.deepEqual(await setSetting(c.transport, 'firstcopy', 0, c.ctx), { ok: true, live: 0 });
    assert.deepEqual(await setSetting(c.transport, 'hdr', 1, c.ctx), { ok: true, live: 1 });
    assert.deepEqual(c.card.cfg, { 0x01: 1, 0x02: 0, 0x06: 0, 0x07: 1, 0x08: 0x7f });
    assert.deepEqual(c.card.saved, {}, 'nothing was saved');
    assert.deepEqual(sets(c.card), [[0x01, 1, 1], [0x02, 1, 0], [0x06, 1, 0], [0x07, 1, 1]]);
    assert.equal(c.card.unanswered, 0);
    assert.ok(c.sent.every((r) => r.cmd[0] === 0xa2 && r.timeoutMs === TIMEOUT));
  }
});

test('extreme needs protocol 20, and is not low', async () => {
  for (const proto of [18, 19]) {
    const c = await connect({ pid: 0x2131, proto });
    await assert.rejects(setSetting(c.transport, 'latency', LATENCY.extreme, c.ctx), (e) => e instanceof Refused && e.message === WHY_OFF.extreme);
    assert.equal(c.sent.length, 0, 'refused before any report');
    assert.equal(c.card.cfg[0x01], 0);
  }
  for (const proto of [20, 21]) {
    const c = await connect({ pid: 0x2130, proto });
    assert.deepEqual(await setSetting(c.transport, 'latency', LATENCY.extreme, c.ctx), { ok: true, live: 2 });
    assert.equal(c.card.cfg[0x01], 2);
    const s = await readSettings(c.transport, c.ctx);
    assert.equal(valueText('latency', s.items.latency.live), 'Extreme');
    assert.equal(statusLines(await readLive(c.transport)).latency, 'Extreme');
    // ... and back
    assert.deepEqual(await setSetting(c.transport, 'latency', LATENCY.low, c.ctx), { ok: true, live: 1 });
    assert.equal(statusLines(await readLive(c.transport)).latency, 'Low');
  }
});

test('native needs protocol 22: the picture 1:1 in the top-left corner, and status page 18', async () => {
  assert.equal(NATIVE_MIN_PROTO, 22);
  for (const proto of PROTOS) {
    const c = await connect({ pid: 0x2131, proto });
    await assert.rejects(setSetting(c.transport, 'pillarbox', SHAPE.native, c.ctx), (e) => e instanceof Refused && e.message === WHY_OFF.native);
    assert.equal(c.sent.length, 0, 'refused before any report');
    assert.equal(c.card.cfg[0x02], 1);
    // and no line about the picture, because page 18 is not asked for
    const live = await readLive(c.transport);
    assert.equal(live.picture, null);
    assert.equal(statusLines(live).picture, null);
    assert.ok(!c.card.pagesRead.has(18));
  }
  for (const pid of BOARDS) {
    const c = await connect({ pid, proto: 22, signal: { w: 1280, h: 720, hz: 60, colour: 0, rgbFull: true, bits: 8 },
      picture: { w: 1920, h: 1080, topLeft: false, oneToOne: false } });
    // as the card starts: pillarbox, the picture scaled into the middle
    let live = await readLive(c.transport);
    assert.deepEqual([...c.card.pagesRead].sort((a, b) => a - b), [0, 1, 3, 4, 8, 9, 13, 15, 16, 18]);
    assert.deepEqual(live.picture, { width: 1920, height: 1080, topLeft: false, oneToOne: false });
    assert.equal(statusLines(live).picture, '1920x1080, centred, scaled');
    // native
    c.card.picture = null; // what the simulation makes of the setting
    assert.deepEqual(await setSetting(c.transport, 'pillarbox', SHAPE.native, c.ctx), { ok: true, live: 2 });
    assert.equal(c.card.cfg[0x02], 2);
    assert.deepEqual(sets(c.card), [[0x02, 1, 2]]);
    const s = await readSettings(c.transport, c.ctx);
    assert.equal(s.items.pillarbox.live, 2);
    assert.equal(valueText('pillarbox', s.items.pillarbox.live), 'Native');
    assert.equal(settingsDigest(s.items).replace(/^\d settings\. /, ''), 'Changed since the card started: Picture shape (Native)');
    live = await readLive(c.transport);
    assert.equal(statusLines(live).picture, '1280x720, in the top-left corner, 1:1 (not scaled)');
    // saved, and what the card starts with says so
    assert.deepEqual(await saveSetting(c.transport, 'pillarbox', c.ctx), { ok: true, saved: 2 });
    assert.equal(c.card.saved[0x02], 2);
    assert.equal(savedText('pillarbox', 2), 'Card starts with Native');
    // ... and back
    assert.deepEqual(await setSetting(c.transport, 'pillarbox', SHAPE.stretch, c.ctx), { ok: true, live: 0 });
    assert.equal(valueText('pillarbox', 0), 'Off');
    assert.equal(valueText('pillarbox', 1), 'On');
    assert.equal(valueText('pillarbox', 3), 'value 3');
    // without a picture there is no such line
    c.card.signal = null;
    assert.equal(statusLines(await readLive(c.transport)).picture, null);
    assert.equal(c.card.unanswered, 0);
  }
  // a value that is none is not sent to any firmware
  const c = await connect({ pid: 0x2130, proto: 22 });
  await assert.rejects(setSetting(c.transport, 'pillarbox', 3, c.ctx), /not a value of this setting/);
  await assert.rejects(setSetting(c.transport, 'firstcopy', 2, c.ctx), /not a value of this setting/);
  assert.equal(c.sent.length, 0);
});

test('a setting is never sent to firmware that lacks it', async () => {
  // HDR and the jack on an MS2130, whatever its protocol
  for (const proto of PROTOS) {
    const c = await connect({ pid: 0x2130, proto });
    for (const [name, value] of [['hdr', 1], ['jack', 0x65]]) {
      await assert.rejects(setSetting(c.transport, name, value, c.ctx), Refused);
      await assert.rejects(saveSetting(c.transport, name, c.ctx), Refused);
    }
    assert.equal(c.sent.length, 0);
  }
  // first-copy before protocol 15: by the protocol alone
  const old = await connect({ pid: 0x2131, proto: 18 });
  await assert.rejects(setSetting(old.transport, 'firstcopy', 0, { proto: 14, pid: 0x2131 }), (e) => e.message === WHY_OFF.proto);
  assert.equal(old.sent.length, 0);
  // the jack on a card without the codec: the card is asked, says no, and nothing is set
  const bare = await connect({ pid: 0x2131, proto: 20, codec: false });
  await assert.rejects(setSetting(bare.transport, 'jack', 0x65, bare.ctx), (e) => e instanceof Refused && e.message === WHY_OFF.jack);
  await assert.rejects(saveSetting(bare.transport, 'jack', bare.ctx), Refused);
  assert.equal(sets(bare.card).length, 0);
  assert.equal(bare.card.cfg[0x08], 0x7f);
  // values that are none of the setting's, and settings that are none of this page's
  const c = await connect({ pid: 0x2131, proto: 20 });
  for (const [name, value] of [['latency', 3], ['latency', -1], ['latency', 1.5], ['pillarbox', 2], ['hdr', 0xff], ['jack', 0x2f],
    ['jack', 0x80], ['jack', 1], ['fast-usb', 1], ['fast-sdram', 1], ['usb2', 1], ['latency', '1'], ['latency', NaN]]) {
    await assert.rejects(setSetting(c.transport, name, value, c.ctx), Refused, `${name} ${value}`);
  }
  await assert.rejects(saveSetting(c.transport, 'fast-usb', c.ctx), Refused);
  assert.equal(c.sent.length, 0);
  // saving before there were saved settings
  await assert.rejects(saveSetting(c.transport, 'latency', { proto: 4, pid: 0x2131 }), (e) => e.message === WHY_OFF.noStore);
  assert.equal(c.sent.length, 0);
});

test('live and saved are two values, and saving stores the live one', async () => {
  const c = await connect({ pid: 0x2131, proto: 20 });
  const read = async () => (await readSettings(c.transport, c.ctx)).items;
  await setSetting(c.transport, 'latency', LATENCY.low, c.ctx);
  assert.deepEqual((await read()).latency, { shown: true, available: true, live: 1, saved: UNSET });
  assert.deepEqual(await saveSetting(c.transport, 'latency', c.ctx), { ok: true, saved: 1 });
  assert.deepEqual(c.card.saved, { 0x01: 1 });
  // the live value moves on, the saved one stays
  await setSetting(c.transport, 'latency', LATENCY.tearfree, c.ctx);
  const now = (await read()).latency;
  assert.equal(now.live, 0);
  assert.equal(now.saved, 1);
  assert.equal(valueText('latency', now.live), 'Tear-free');
  assert.equal(savedText('latency', now.saved), 'Card starts with Low');
  assert.equal(c.card.cfg[0x01], 0);
  // extreme is saved as extreme
  await setSetting(c.transport, 'latency', LATENCY.extreme, c.ctx);
  assert.deepEqual(await saveSetting(c.transport, 'latency', c.ctx), { ok: true, saved: 2 });
  // a save gets the long timeout: it can erase a flash sector first
  const saves = c.sent.filter((r) => r.cmd[0] === 0xa2 && r.cmd[1] & CFG_SAVED && r.cmd[2]);
  assert.deepEqual(saves.map((r) => [r.cmd[1], r.cmd[3], r.timeoutMs]), [[0x81, 1, SAVE_TIMEOUT], [0x81, 2, SAVE_TIMEOUT]]);
  assert.equal(SAVE_TIMEOUT, 3000);
  // the other settings, and what is shown for one that was never saved
  await setSetting(c.transport, 'hdr', 1, c.ctx);
  assert.deepEqual(await saveSetting(c.transport, 'hdr', c.ctx), { ok: true, saved: 1 });
  assert.deepEqual(await saveSetting(c.transport, 'jack', c.ctx), { ok: true, saved: 0x7f });
  assert.deepEqual(c.card.saved, { 0x01: 2, 0x07: 1, 0x08: 0x7f });
  assert.equal(savedText('pillarbox', (await read()).pillarbox.saved), 'Card starts with On (built in)');
  assert.equal(savedText('pillarbox', null), 'Default unknown');
  assert.equal(c.card.unanswered, 0);
});

test('a write the card turns down, and a save that fails, are told as such', async () => {
  const c = await connect({ pid: 0x2131, proto: 20, stuck: [0x07] });
  assert.deepEqual(await setSetting(c.transport, 'hdr', 1, c.ctx), { ok: false, live: 0 });
  // a flash that is too small, a write that fails, and a field the firmware does not save
  c.card.store = 0;
  assert.deepEqual(await saveSetting(c.transport, 'latency', c.ctx), { ok: false, why: WHY_OFF.store });
  c.card.store = 2;
  c.card.saveResult = 2;
  assert.deepEqual(await saveSetting(c.transport, 'latency', c.ctx), { ok: false, why: "The card couldn't write the setting to its flash." });
  c.card.saveResult = 3;
  assert.deepEqual(await saveSetting(c.transport, 'latency', c.ctx), { ok: false, why: "The firmware on the card can't save this setting." });
  c.card.saveResult = 9;
  assert.deepEqual(await saveSetting(c.transport, 'latency', c.ctx), { ok: false, why: "The card couldn't save the setting (answer 9)." });
  assert.deepEqual(c.card.saved, {});
  // a report that does not get through is an error, not a refusal
  c.card.unplugged = true;
  await assert.rejects(setSetting(c.transport, 'latency', 1, c.ctx), (e) => !(e instanceof Refused));
});

test('the level of the 3.5 mm output: dB above and below 0x79, mute below 0x30', async () => {
  assert.deepEqual([JACK_0DB, JACK_MIN, JACK_MAX], [0x79, 0x30, 0x7f]);
  assert.equal(jackText(0x7f), '+6 dB');
  assert.equal(jackText(0x7a), '+1 dB');
  assert.equal(jackText(0x79), '0 dB');
  assert.equal(jackText(0x78), '-1 dB');
  assert.equal(jackText(0x65), '-20 dB');
  assert.equal(jackText(0x30), '-73 dB');
  assert.equal(jackText(0x2f), 'Muted');
  assert.equal(jackText(0), 'Muted');
  assert.equal(jackText(0xf0), '+6 dB', 'the card never goes above its top');
  assert.equal(jackDb(0x65), -20);
  assert.equal(jackDb(0x10), null);
  assert.equal(jackLevel(-20), 0x65);
  assert.equal(jackLevel(6), 0x7f);
  assert.equal(jackLevel(0), 0x79);
  assert.equal(jackLevel(-73), 0x30);
  assert.equal(jackLevel(null), 0);
  assert.equal(jackLevel(40), 0x7f, 'clamped');
  assert.equal(jackLevel(-200), 0x30, 'clamped, not muted');
  for (let db = -73; db <= 6; db++) assert.equal(jackDb(jackLevel(db)), db);
  assert.equal(savedText('jack', UNSET), 'Card starts with +6 dB (built in)');
  assert.equal(valueText('jack', 0x65), '-20 dB');

  const c = await connect({ pid: 0x2131, proto: 20 });
  assert.deepEqual(await setSetting(c.transport, 'jack', jackLevel(-20), c.ctx), { ok: true, live: 0x65 });
  assert.equal(c.card.cfg[0x08], 0x65);
  assert.deepEqual(await saveSetting(c.transport, 'jack', c.ctx), { ok: true, saved: 0x65 });
  assert.deepEqual(await setSetting(c.transport, 'jack', jackLevel(null), c.ctx), { ok: true, live: 0 });
  assert.equal(c.card.cfg[0x08], 0);
  const items = (await readSettings(c.transport, c.ctx)).items;
  assert.equal(valueText('jack', items.jack.live), 'Muted');
  assert.equal(savedText('jack', items.jack.saved), 'Card starts with -20 dB');
});
