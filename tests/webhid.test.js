// SPDX-License-Identifier: MIT
// src/webhid.js: what a device is, the report framing, and errors in plain words.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { featureShape, identify, describe, explainError, WebHidTransport, TransportError, FILTERS } from '../src/webhid.js';
import { findCard } from '../src/protocol.js';
import { SimCard } from './sim.js';

const cmd = (...b) => { const c = new Uint8Array(8); c.set(b); return c; };

/** A HIDDevice that records what it is asked and answers with what the test gives it */
function fakeDevice({ reportId = 0, bytes = 8, reply = null, fail = null, hang = false } = {}) {
  const sent = [];
  return {
    sent,
    opened: true,
    vendorId: 0x345f,
    productId: 0x2131,
    collections: [{ featureReports: [{ reportId, items: [{ reportSize: 8, reportCount: bytes }] }] }],
    async sendFeatureReport(id, data) {
      if (hang) return new Promise(() => {});
      if (fail) throw fail;
      sent.push({ id, data: [...new Uint8Array(data.buffer, data.byteOffset, data.byteLength)] });
    },
    async receiveFeatureReport(id) {
      if (fail) throw fail;
      sent.push({ id, get: true });
      const r = Uint8Array.from(reply);
      return new DataView(r.buffer);
    },
  };
}

test('the filters cover every USB ID the protocol code knows, and nothing else', () => {
  for (const f of FILTERS) assert.ok(findCard(f.vendorId, f.productId));
  assert.equal(FILTERS.length, 6);
});

test('the report ID and length come from the collections', () => {
  assert.deepEqual(featureShape(fakeDevice({ reportId: 1 })), { reportId: 1, byteLength: 8 });
  assert.deepEqual(featureShape(fakeDevice({ reportId: 0 })), { reportId: 0, byteLength: 8 });
  assert.deepEqual(featureShape(fakeDevice({ reportId: 3, bytes: 16 })), { reportId: 3, byteLength: 16 });
  assert.equal(featureShape(fakeDevice({ bytes: 4 })), null);
  assert.equal(featureShape({ collections: [] }), null);
  assert.equal(featureShape({ collections: [{ inputReports: [{ reportId: 0, items: [] }] }] }), null);
  // in a nested collection, next to items given in bits
  const nested = { collections: [{ featureReports: [], children: [{
    featureReports: [{ reportId: 2, items: [{ reportSize: 1, reportCount: 32 }, { reportSize: 16, reportCount: 2 }] }],
  }] }] };
  assert.deepEqual(featureShape(nested), { reportId: 2, byteLength: 8 });
});

test('what a card is: board and firmware', () => {
  const what = (card) => { const i = identify(card.hidDevice()); return [i.board?.name ?? null, i.firmware, i.shape.reportId]; };
  assert.deepEqual(what(new SimCard({ pid: 0x2130, kind: 'open' })), ['MS2130', 'open-ms2130', 1]);
  assert.deepEqual(what(new SimCard({ pid: 0x2131, kind: 'open' })), ['MS2131', 'open-ms2130', 1]);
  assert.deepEqual(what(new SimCard({ pid: 0x2131, kind: 'stock' })), ['MS2131', 'stock', 0]);
  assert.deepEqual(what(new SimCard({ rom: true })), [null, 'rom', 0]);
  // an S board declares a report ID with either firmware, so the page names none
  for (const kind of ['stock', 'open']) {
    assert.deepEqual(what(new SimCard({ pid: 0x2132, kind })), ['MS2130S', 'unknown', 1]);
    assert.deepEqual(what(new SimCard({ pid: 0x2133, kind })), ['MS2131S', 'unknown', 1]);
    assert.equal(describe(identify(new SimCard({ pid: 0x2132, kind }).hidDevice())), 'MS2130S (not supported here)');
    assert.equal(describe(identify(new SimCard({ pid: 0x2133, kind }).hidDevice())), 'MS2131S (not supported here)');
  }
  assert.equal(identify({ vendorId: 0x046d, productId: 0xc52b, collections: [] }), null);
  assert.equal(describe(identify(new SimCard({ pid: 0x2131, kind: 'stock' }).hidDevice())), 'MS2131, running the stock firmware');
  assert.match(describe(identify(new SimCard({ rom: true }).hidDevice())), /^ROM loader/);
});

test('a command goes out as the ID argument and exactly the declared number of bytes', async () => {
  for (const [reportId, bytes] of [[1, 8], [0, 8], [1, 16]]) {
    const dev = fakeDevice({ reportId, bytes });
    await new WebHidTransport(dev, featureShape(dev)).set(cmd(0xf7, 1, 0, 2, 0, 1, 0));
    assert.equal(dev.sent.length, 1);
    assert.equal(dev.sent[0].id, reportId);
    assert.deepEqual(dev.sent[0].data, [0xf7, 1, 0, 2, 0, 1, 0, 0, ...new Array(bytes - 8).fill(0)]);
  }
});

test('a reply is the 8 data bytes, with or without the report ID in front', async () => {
  const data = [0x3c, 0xc3, 0xd0, 0xa2, 5, 6, 7, 8];
  const get = async (o) => { const dev = fakeDevice(o); return [...await new WebHidTransport(dev, featureShape(dev)).get()]; };
  assert.deepEqual(await get({ reportId: 0, reply: data }), data);
  assert.deepEqual(await get({ reportId: 1, reply: data }), data);
  assert.deepEqual(await get({ reportId: 1, reply: [1, ...data] }), data);
  assert.deepEqual(await get({ reportId: 0, reply: [0, ...data] }), data);
  // data that starts with the value of the ID is not taken for an ID
  assert.deepEqual(await get({ reportId: 1, reply: [1, 1, 2, 3, 4, 5, 6, 7] }), [1, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(await get({ reportId: 1, bytes: 16, reply: [1, ...data, 0, 0, 0, 0, 0, 0, 0, 0] }), data);
  // a longer buffer than declared, as some systems hand back
  assert.deepEqual(await get({ reportId: 1, reply: [1, ...data, 0, 0, 0] }), data);
  assert.deepEqual(await get({ reportId: 0, reply: [...data, 0, 0, 0] }), data);
  await assert.rejects(get({ reportId: 1, reply: [1, 2, 3] }), /The reply has the wrong length/);
});

test('the simulated class driver refuses reports that do not fit the descriptor', async () => {
  for (const kind of ['open', 'stock']) {
    const card = new SimCard({ pid: 0x2130, kind });
    const dev = card.hidDevice();
    await assert.rejects(dev.sendFeatureReport(card.reportId, new Uint8Array(8)), { name: 'InvalidStateError' });
    await dev.open();
    await assert.rejects(dev.sendFeatureReport(card.reportId ^ 1, new Uint8Array(8)), { name: 'NotAllowedError' });
    await assert.rejects(dev.sendFeatureReport(card.reportId, new Uint8Array(9)), { name: 'NotAllowedError' });
    await assert.rejects(dev.receiveFeatureReport(card.reportId ^ 1), { name: 'NotAllowedError' });
    assert.equal(card.badReports, 3);
    await dev.sendFeatureReport(card.reportId, new Uint8Array(8));
    assert.equal((await dev.receiveFeatureReport(card.reportId)).byteLength, 8);
    card.replyWithId = true;
    assert.equal((await dev.receiveFeatureReport(card.reportId)).byteLength, 8 + card.reportId);
  }
});

test('errors come out in plain words', async () => {
  const notAllowed = Object.assign(new Error('Failed to write the feature report.'), { name: 'NotAllowedError' });
  const dev = fakeDevice({ fail: notAllowed });
  const t = new WebHidTransport(dev, featureShape(dev));
  for (const call of [() => t.set(cmd(0xf7)), () => t.get()]) {
    await assert.rejects(call(), (e) => {
      assert.ok(e instanceof TransportError);
      assert.match(e.message, /udev rule/);
      assert.match(e.message, /close OBS, llmon/);
      assert.match(e.message, /the browser says: Failed to write the feature report\./);
      assert.equal(e.cause, notAllowed);
      return true;
    });
  }
  const open = explainError(Object.assign(new Error('Failed to open the device.'), { name: 'NotAllowedError' }), 'open');
  assert.match(open, /could not open the card/);
  assert.match(open, /hidraw/);
  assert.match(open, /udev rule/);
  assert.match(explainError(Object.assign(new Error('x'), { name: 'InvalidStateError' }), 'send'), /not open any more/);
  assert.match(explainError(Object.assign(new Error('x'), { name: 'NotFoundError' }), 'receive'), /The card is gone/);
});

test('a card that stops answering does not hang the page', async () => {
  const dev = fakeDevice({ hang: true });
  const t = new WebHidTransport(dev, featureShape(dev));
  await assert.rejects(t.set(cmd(0xfe), 30), /The card did not answer within 0\.03 s/);
});
