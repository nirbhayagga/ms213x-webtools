// SPDX-License-Identifier: MIT
// src/reload.js and src/reconnect.js: starting the new firmware without a replug. The simulated
// open-ms213x card answers status pages and the restart op as hid_handle_reload() of the firmware
// does, leaves USB once its answer was read, and comes back on a simulated navigator.hid.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flash, verify } from '../src/flash.js';
import { loadImage } from '../src/image.js';
import { BOARDS } from '../src/protocol.js';
import { identify, openDevice, WebHidTransport } from '../src/webhid.js';
import {
  imageHasCatch, readStatus, startImage, restartCard, reloadOp, cardBlocker, statusBlocker, whyNotText, refusalText,
  REFUSALS, WHY_NOT, CATCH_ADDR, CATCH_CODE,
} from '../src/reload.js';
import { waitForRestart, BACK_MS, LEAVE_MS } from '../src/reconnect.js';
import { SimCard, SimHid, makeImage, fixChecksums, fastClock } from './sim.js';

const [MS2130, MS2131] = BOARDS;
const NEW = makeImage(0x2131, { withCatch: true, seed: 5 });
const NEW_IMG = loadImage(NEW, 'new.bin');

/** An MS2131 (or another card) that already holds the new image, as after a verified write */
function cardWith(image, opts = {}) {
  return new SimCard({ pid: 0x2131, kind: 'open', ...opts }).load(image);
}

async function connect(card) {
  const device = card.hidDevice();
  await device.open();
  const info = identify(device);
  return { device, info, transport: new WebHidTransport(device, info.shape) };
}

test('which images have the hand-over catch', () => {
  assert.equal(CATCH_ADDR, 0xf6e3);
  assert.deepEqual([...CATCH_CODE], [0x90, 0xff, 0xff, 0x74, 0x01, 0xf0, 0x80, 0xfe]);
  assert.equal(imageHasCatch(NEW_IMG), true);
  assert.deepEqual([...NEW.subarray(0x30 + 0xf6e3, 0x30 + 0xf6e3 + 8)], [...CATCH_CODE]);
  // an image of an older release: too short to reach it
  assert.equal(imageHasCatch(loadImage(makeImage(0x2131))), false);
  // long enough, other bytes there
  const other = NEW.slice();
  other[0x30 + CATCH_ADDR + 3] ^= 0xff;
  assert.equal(imageHasCatch(loadImage(fixChecksums(other))), false);
  // the code ends inside the catch
  const short = makeImage(0x2131, { codeLen: CATCH_ADDR + 4 });
  short.set(CATCH_CODE.slice(0, 4), 0x30 + CATCH_ADDR);
  assert.equal(imageHasCatch(loadImage(fixChecksums(short))), false);
  // the last byte of the code is the last byte of the catch: just enough
  const exact = makeImage(0x2131, { codeLen: CATCH_ADDR + 8 });
  exact.set(CATCH_CODE, 0x30 + CATCH_ADDR);
  assert.equal(imageHasCatch(loadImage(fixChecksums(exact))), true);
  // an MS2130S image never has it
  assert.equal(imageHasCatch(loadImage(makeImage(0x2132, { s: true }))), false);
});

test('the status of the running firmware: protocol, restart bit, build', async () => {
  const read = async (opts) => readStatus((await connect(new SimCard(opts).load(NEW))).transport);
  assert.deepEqual(await read({ pid: 0x2131 }), { proto: 19, canReload: true, build: { id: '6bff1cea', count: 412, dirty: false } });
  assert.equal((await read({ pid: 0x2131, proto: 18 })).canReload, false);
  assert.equal((await read({ pid: 0x2131, proto: 18, reload: true })).canReload, false);
  assert.equal((await read({ pid: 0x2131, reload: false })).canReload, false);
  assert.equal((await read({ pid: 0x2130 })).canReload, true);
  // the stock firmware and the ROM loader have no status pages
  assert.equal(await read({ pid: 0x2131, kind: 'stock' }), null);
  assert.equal(await read({ rom: true }), null);
  assert.equal(statusBlocker(null), 'status');
  assert.equal(statusBlocker({ proto: 18, canReload: false }), 'proto');
  assert.equal(statusBlocker({ proto: 19, canReload: false }), 'build');
  assert.equal(statusBlocker({ proto: 20, canReload: true }), null);
});

test('after a verified write the card is asked to restart, and leaves once the answer was read', async () => {
  const card = cardWith(makeImage(0x2131, { seed: 99 }));
  const c = await connect(card);
  const r = await flash(c.transport, c.info, NEW, { ...fastClock() });
  assert.equal(r.ok, true);
  assert.equal(card.reloadOps.length, 0, 'the write itself never sends the op');
  const started = await startImage(c.transport, c.info, loadImage(NEW));
  assert.deepEqual(started, { started: true });
  assert.deepEqual(card.reloadOps, [1]);
  assert.equal(card.restarts, 1);
  assert.equal(card.badReports, 0);
  // it is off USB now
  await assert.rejects(c.transport.get());
});

test('an MS2130 restarts the same way', async () => {
  const image = makeImage(0x2130, { withCatch: true, seed: 6 });
  const card = cardWith(makeImage(0x2130, { seed: 98 }), { pid: 0x2130 });
  const c = await connect(card);
  assert.equal((await flash(c.transport, c.info, image, { ...fastClock() })).ok, true);
  assert.deepEqual(await startImage(c.transport, c.info, loadImage(image)), { started: true });
  assert.deepEqual(card.reloadOps, [1]);
  assert.equal(card.restarts, 1);
});

test('the op is never sent when a condition fails', async () => {
  const stockImage = makeImage(0x2131, { seed: 3 });
  const cases = [
    ['an MS2130 written as an MS2131', { pid: 0x2130 }, NEW_IMG, MS2131, 'board'],
    ['an MS2130S', { pid: 0x2132, reload: true }, NEW_IMG, null, 'board'],
    ['the stock firmware', { kind: 'stock' }, NEW_IMG, null, 'firmware'],
    ['a ROM loader, board chosen', { rom: true }, NEW_IMG, MS2131, 'board'],
    ['an MS2131 written as an MS2130', {}, NEW_IMG, MS2130, 'board'],
    ['status protocol 18', { proto: 18 }, NEW_IMG, null, 'proto'],
    ['status protocol 18 with the bit set', { proto: 18, reload: true }, NEW_IMG, null, 'proto'],
    ['protocol 19 without the bit', { reload: false }, NEW_IMG, null, 'build'],
    ['an image without the catch', {}, loadImage(stockImage), null, 'image'],
  ];
  for (const [name, opts, img, forced, why] of cases) {
    const card = cardWith(NEW, opts);
    const c = await connect(card);
    const r = await startImage(c.transport, c.info, img, { forced });
    assert.deepEqual(r, { started: false, why }, name);
    assert.deepEqual(card.reloadOps, [], `${name}: the op was sent`);
    assert.equal(card.restarts, 0, name);
    assert.equal(card.erases + card.writes, 0, name);
    assert.ok(WHY_NOT[why] && whyNotText(r) === WHY_NOT[why]);
  }
  // the checks that need no report do not send one either
  const stock = cardWith(NEW, { kind: 'stock' });
  const c = await connect(stock);
  await startImage(c.transport, c.info, NEW_IMG);
  assert.equal(stock.statusReads, 0);
  assert.equal(cardBlocker(null), 'board');
  assert.equal(cardBlocker({ board: MS2131, firmware: 'open-ms2130' }), null);
});

test('every result code of the firmware is a refusal in plain words, and nothing restarts', async () => {
  const blank = new Uint8Array(0x10000).fill(0xff);
  const cases = [
    [1, { reloadResult: 1 }, NEW],
    [2, { reloadResult: 2 }, NEW],
    [3, {}, blank], // no header in the flash
    [4, {}, makeImage(0x2131, { seed: 3 })], // the image in the flash has no catch
    [5, { ff10: 0 }, NEW],
    [9, { reloadResult: 9 }, NEW], // a code from a later firmware
  ];
  const seen = new Set();
  for (const [code, opts, inFlash] of cases) {
    const card = cardWith(inFlash, opts);
    const c = await connect(card);
    const r = await startImage(c.transport, c.info, NEW_IMG);
    assert.deepEqual(r, { started: false, why: 'refused', code });
    assert.deepEqual(card.reloadOps, [1]);
    assert.equal(card.restarts, 0);
    const text = whyNotText(r);
    assert.equal(text, refusalText(code));
    assert.match(text, /^[A-Z].*\.$/);
    assert.ok(!seen.has(text));
    seen.add(text);
    // the card still answers
    assert.ok(await readStatus(c.transport));
  }
  assert.deepEqual(Object.keys(REFUSALS), ['1', '2', '3', '4', '5']);
});

test('an answer that is not for the op, and a report that fails, start nothing', async () => {
  const answers = (list) => {
    const sent = [];
    return { sent, set: async (c) => { sent.push([...c.subarray(0, 4)]); }, get: async () => Uint8Array.from(list.shift()) };
  };
  const card = { board: MS2131, firmware: 'open-ms2130' };
  const ok4 = [0xa1, 4, 19, 18, 0, 0, 0x06, 0];
  // the answer still holds the status page
  let t = answers([ok4, ok4]);
  assert.deepEqual(await startImage(t, card, NEW_IMG), { started: false, why: 'answer' });
  // the answer is for go = 0
  t = answers([ok4, [0xa4, 0, 0, 0, 0, 0, 0, 0]]);
  assert.deepEqual(await startImage(t, card, NEW_IMG), { started: false, why: 'answer' });
  // no status page at all: the op is not sent
  t = answers([[0, 0, 0, 0, 0, 0, 0, 0]]);
  assert.deepEqual(await startImage(t, card, NEW_IMG), { started: false, why: 'status' });
  assert.deepEqual(t.sent, [[0xa1, 4, 0, 0]]);
  // the status read fails
  const broken = { set: async () => { throw new Error('gone'); }, get: async () => new Uint8Array(8) };
  assert.deepEqual(await startImage(broken, card, NEW_IMG), { started: false, why: 'error', message: 'gone' });
  // what goes out is exactly A4 01 'L' 'D'
  t = answers([ok4, [0xa4, 1, 0, 0, 0, 0, 0, 0]]);
  assert.deepEqual(await startImage(t, card, NEW_IMG), { started: true });
  assert.deepEqual(t.sent, [[0xa1, 4, 0, 0], [0xa4, 1, 0x4c, 0x44]]);
});

test('the firmware calls a restart off when another report comes before its answer is read', async () => {
  const card = cardWith(NEW);
  const c = await connect(card);
  const cmd = (...b) => { const x = new Uint8Array(8); x.set(b); return x; };
  await c.transport.set(cmd(0xa4, 1, 0x4c, 0x44));
  await c.transport.set(cmd(0xa1, 0));
  await c.transport.get();
  assert.equal(card.restarts, 0);
  // go = 0 only checks
  assert.equal(await reloadOp(c.transport, 0), 0);
  assert.equal(card.restarts, 0);
  // a wrong key is result 2
  await c.transport.set(cmd(0xa4, 1, 0x4c, 0x45));
  assert.equal((await c.transport.get())[2], 2);
  assert.equal(card.restarts, 0);
});

test('the restart button: check first, then go', async () => {
  const card = cardWith(NEW);
  let c = await connect(card);
  assert.deepEqual(await restartCard(c.transport, c.info), { started: true });
  assert.deepEqual(card.reloadOps, [0, 1]);
  assert.equal(card.restarts, 1);

  // the firmware looks at the image in the flash: none, or one without the catch
  for (const [inFlash, code] of [[new Uint8Array(0x10000).fill(0xff), 3], [makeImage(0x2131, { seed: 3 }), 4]]) {
    const refused = cardWith(inFlash);
    c = await connect(refused);
    assert.deepEqual(await restartCard(c.transport, c.info), { started: false, why: 'refused', code });
    assert.deepEqual(refused.reloadOps, [0], 'go = 1 is not sent after a refused check');
    assert.equal(refused.restarts, 0);
  }
  // cards that cannot: nothing is sent
  for (const opts of [{ pid: 0x2132 }, { kind: 'stock' }, { proto: 18 }, { reload: false }, { rom: true }]) {
    const no = cardWith(NEW, opts);
    c = await connect(no);
    assert.equal((await restartCard(c.transport, c.info)).started, false);
    assert.deepEqual(no.reloadOps, []);
  }
});

/** Plug a card into a simulated navigator.hid, let it restart, and wait as the page does */
async function restartOn(hidOpts, cardOpts = {}, { extra = null } = {}) {
  const hid = new SimHid(hidOpts);
  const card = cardWith(NEW, cardOpts);
  const device = hid.plug(card);
  if (extra) hid.plug(extra);
  await device.open();
  const info = identify(device);
  const before = await hid.getDevices();
  const started = await startImage(new WebHidTransport(device, info.shape), info, NEW_IMG);
  assert.equal(started.started, true);
  const found = await waitForRestart(hid, device, { identify, before, now: hid.now, sleep: hid.sleep });
  assert.equal(hid.listening(), 0, 'the listeners are taken off again');
  return { hid, card, device, found };
}

test('the card comes back and the browser kept the permission: found without a chooser', async () => {
  for (const events of [true, false]) {
    const { hid, card, device, found } = await restartOn({ events });
    assert.equal(found.outcome, 'back');
    assert.notEqual(found.device, device);
    assert.equal(found.info.board, MS2131);
    assert.equal(found.info.firmware, 'open-ms2130');
    assert.ok(hid.ms >= 2200 && hid.ms <= 2400, `back after ${hid.ms} ms`);
    assert.equal(hid.choosers, 0);
    // the old object is dead, the new one talks to the new firmware and holds the image
    await assert.rejects(device.open(), { name: 'NotFoundError' });
    const again = await openDevice(found.device);
    assert.equal((await readStatus(again.transport)).proto, 19);
    assert.equal((await verify(again.transport, again.info, NEW, { ...fastClock() })).ok, true);
    assert.equal(card.restarts, 1);
  }
});

test('the card comes back, but the browser wants the chooser again: no error, the page asks to connect', async () => {
  const { hid, found } = await restartOn({ keepsPermission: false });
  assert.deepEqual(found, { outcome: 'none' });
  assert.ok(hid.ms >= BACK_MS && hid.ms < BACK_MS + 500);
  assert.deepEqual(await hid.getDevices(), []);
  // "Connect a card" then finds it, running the new firmware
  const [device] = await hid.requestDevice();
  const again = await openDevice(device);
  assert.equal(again.info.firmware, 'open-ms2130');
  assert.equal((await verify(again.transport, again.info, NEW, { ...fastClock() })).ok, true);
});

test('the card comes back as the ROM loader', async () => {
  // the page has permission for the loader (it was used in this browser before)
  let r = await restartOn({ romPermitted: true }, { returns: 'rom' });
  assert.equal(r.found.outcome, 'rom');
  assert.equal(r.found.info.board, null);
  assert.equal(r.found.info.firmware, 'rom');
  assert.ok(r.hid.ms < 2500);
  // it has not: the page sees nothing, and the chooser then shows a ROM loader
  r = await restartOn({ romPermitted: false }, { returns: 'rom' });
  assert.deepEqual(r.found, { outcome: 'none' });
  const [device] = await r.hid.requestDevice();
  assert.equal(identify(device).firmware, 'rom');
});

test('the card never comes back, or never leaves', async () => {
  let r = await restartOn({}, { returns: 'never' });
  assert.deepEqual(r.found, { outcome: 'none' });
  assert.ok(r.hid.ms >= BACK_MS);
  r = await restartOn({}, { returns: 'stays' });
  assert.deepEqual(r.found, { outcome: 'stayed' });
  assert.equal(r.card.restarts, 1);
  assert.ok(r.hid.ms >= LEAVE_MS && r.hid.ms < LEAVE_MS + 500);
  // it still answers on the same device
  assert.ok(await readStatus(new WebHidTransport(r.device, identify(r.device).shape)));
});

test('the waits are the native tool\'s: 12 s to leave USB, then 10 s to come back', async () => {
  assert.equal(LEAVE_MS, 12000);
  assert.equal(BACK_MS, 10000);
  // a card that is silent for a long time before it leaves, and back well after 10 s from the start
  let r = await restartOn({ leaveMs: 11000, backMs: 19000 });
  assert.equal(r.found.outcome, 'back');
  assert.ok(r.hid.ms >= 19000 && r.hid.ms < 19500);
  // the 10 s count from when it left, and end
  r = await restartOn({ leaveMs: 3000, backMs: 12500 });
  assert.equal(r.found.outcome, 'back');
  r = await restartOn({ leaveMs: 3000, backMs: 13500 });
  assert.deepEqual(r.found, { outcome: 'none' });
  assert.ok(r.hid.ms >= 3000 + BACK_MS && r.hid.ms < 3000 + BACK_MS + 500);
  // still there after 12 s: it did not restart, whatever happens later
  r = await restartOn({ leaveMs: 12500, backMs: 13000 });
  assert.deepEqual(r.found, { outcome: 'stayed' });
});

test('a second card of the same kind is not taken for the one that restarted', async () => {
  const other = cardWith(NEW);
  let r = await restartOn({}, { returns: 'never' }, { extra: other });
  assert.deepEqual(r.found, { outcome: 'none' });
  assert.equal(other.restarts, 0);
  // and when the first does come back, it is the one that is found
  r = await restartOn({}, {}, { extra: cardWith(NEW) });
  assert.equal(r.found.outcome, 'back');
  assert.equal(r.found.device.card, r.card);
  // a ROM loader that was there before is not news
  const rom = new SimCard({ rom: true });
  r = await restartOn({}, { returns: 'never' }, { extra: rom });
  assert.deepEqual(r.found, { outcome: 'none' });
});
