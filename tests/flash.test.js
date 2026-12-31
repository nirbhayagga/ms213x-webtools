// SPDX-License-Identifier: MIT
// The operations of src/flash.js against simulated cards, through the WebHID transport.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { backup, verify, flash, looksLikeMs2131 } from '../src/flash.js';
import { BOARDS, FLASH_LEN, SERIAL_ADDR, Refused, FlashError, findCard } from '../src/protocol.js';
import { identify, WebHidTransport } from '../src/webhid.js';
import { SimCard, makeImage, fixChecksums, fastClock } from './sim.js';

const [MS2130, MS2131, MS2130S] = BOARDS;
const KINDS = ['open', 'stock'];

/** A card that runs some older firmware for its board */
function makeCard(pid, kind = 'open') {
  return new SimCard({ pid, kind }).load(makeImage(pid, { s: pid === 0x2132, seed: 99 }));
}

/** Connect as the page does. Returns what the operations need. */
async function connect(card, extra = {}) {
  const device = card.hidDevice();
  await device.open();
  const info = identify(device);
  assert.ok(info?.shape, 'the card has a feature report');
  const lines = [];
  return {
    transport: new WebHidTransport(device, info.shape),
    info,
    lines,
    opts: { ...fastClock(), log: (l) => lines.push(l), ...extra },
  };
}

async function run(op, card, image, extra) {
  const c = await connect(card, extra);
  const result = op === backup ? await op(c.transport, c.info, c.opts) : await op(c.transport, c.info, image, c.opts);
  return { ...result, lines: c.lines };
}

function written(card, image) {
  return card.erases === 1 && Buffer.compare(card.flash.subarray(0, image.length), image) === 0;
}

test('a backup is the flash content, whole, on every kind of card', async () => {
  for (const replyWithId of [false, true]) {
    for (const kind of KINDS) {
      const card = makeCard(0x2131, kind);
      card.replyWithId = replyWithId;
      card.flash.set([1, 2, 3, 4, 5, 6, 7, 9], SERIAL_ADDR);
      const r = await run(backup, card);
      assert.equal(r.data.length, FLASH_LEN);
      assert.deepEqual(Buffer.from(r.data), Buffer.from(card.flash.subarray(0, FLASH_LEN)));
      assert.equal(r.valid, true);
      assert.ok(card.untouched());
      assert.equal(card.badReports, 0);
    }
  }
  // A ROM loader needs no board for a backup, and what it holds is no bootable image
  const rom = new SimCard({ rom: true });
  rom.flash.fill(0xff);
  rom.flash.set([7, 7, 7], 0x4000);
  const r = await run(backup, rom);
  assert.deepEqual(Buffer.from(r.data), Buffer.from(rom.flash.subarray(0, FLASH_LEN)));
  assert.equal(r.valid, false);
  assert.equal(r.empty, false);
  assert.ok(rom.untouched());
});

test('an erased flash is read whole and reported as empty, not as a backup', async () => {
  // in the ROM loader, and on a card left plugged in after an erase, still running from RAM
  for (const card of [new SimCard({ rom: true }), makeCard(0x2130, 'open'), makeCard(0x2131, 'stock')]) {
    card.flash.fill(0xff);
    const r = await run(backup, card);
    assert.equal(r.data.length, FLASH_LEN);
    assert.equal(r.empty, true);
    assert.equal(r.valid, false);
    assert.ok(card.untouched());
  }
  // one byte that is not FF, anywhere, and it is something to keep: an MS2131's serial number alone, too
  for (const at of [0, 0x7123, SERIAL_ADDR, FLASH_LEN - 1]) {
    const card = new SimCard({ rom: true });
    card.flash.fill(0xff);
    card.flash[at] = 0;
    assert.equal((await run(backup, card)).empty, false, `0x${at.toString(16)}`);
  }
  assert.equal((await run(backup, makeCard(0x2131))).empty, false);
});

test('write, then verify: every image on every card', async () => {
  for (const kind of KINDS) {
    for (const im of [MS2130, MS2131]) {
      const image = makeImage(im.pid);
      for (const b of [MS2130, MS2131]) {
        const card = makeCard(b.pid, kind);
        if (im === b) {
          const r = await run(flash, card, image);
          assert.equal(r.ok, true);
          assert.match(r.message, /^Verified: the flash matches the image\nUnplug and replug/);
          assert.ok(written(card, image));
          assert.equal((await run(verify, card, image)).ok, true);
        } else {
          await assert.rejects(run(flash, card, image), (e) => e instanceof Refused &&
            e.message === `REFUSED: the image is for the ${im.name}, the card is an ${b.name}. Nothing was written.`);
          assert.ok(card.untouched());
        }
        assert.equal(card.badReports, 0);
      }
    }
  }
});

test('the header page is written last, and blank pages are not written', async () => {
  for (const kind of KINDS) {
    const image = makeImage(0x2130);
    const card = makeCard(0x2130, kind);
    await run(flash, card, image);
    assert.equal(card.programmed.at(-1), 0);
    assert.equal(card.programmed.indexOf(0), card.programmed.length - 1);
    assert.equal(card.programmed[0], 1);
    assert.ok(!card.programmed.includes(8) && !card.programmed.includes(9)); // 0x800..0x9FF is blank
    assert.equal(card.writes, Math.ceil(image.length / 256) - 2);
  }
});

test('choosing the board never overrules what the image says', async () => {
  for (const im of [MS2130, MS2131]) {
    const image = makeImage(im.pid);
    for (const forced of [MS2130, MS2131, MS2130S]) {
      const card = makeCard(im.pid);
      if (forced === im) assert.equal((await run(flash, card, image, { forced })).ok, true);
      else await assert.rejects(run(flash, card, image, { forced }), Refused);
      assert.ok(forced === im ? written(card, image) : card.untouched());
    }
  }
});

test('an MS2131 that got MS2130 firmware comes back when the user names the board', async () => {
  const image = makeImage(0x2131);
  const card = makeCard(0x2130);
  await assert.rejects(run(flash, card, image), /the image is for the MS2131, the card is an MS2130/);
  assert.ok(card.untouched());
  const r = await run(flash, card, image, { forced: MS2131 });
  assert.equal(r.ok, true);
  assert.ok(written(card, image));
  assert.ok(r.lines.some((l) => l.startsWith('WARNING: the card says it is an MS2130')));
});

test('images without a known USB ID, for an unknown one, or for the MS2130S', async () => {
  const card = makeCard(0x2130);
  const plain = makeImage(0);
  await assert.rejects(run(flash, card, plain), /REFUSED: the image does not say which board it is for/);
  await assert.rejects(run(verify, card, plain), Refused);
  assert.ok(card.untouched());
  assert.equal((await run(flash, card, plain, { forced: MS2130 })).ok, true);
  assert.ok(written(card, plain));

  const other = makeCard(0x2130);
  await assert.rejects(run(flash, other, makeImage(0x2134), { forced: MS2130 }),
    /REFUSED: the image is for 345f:2134, which this tool does not know/);
  await assert.rejects(run(flash, other, makeImage(0x2132, { s: true })),
    /REFUSED: the image is for the MS2130S, the card is an MS2130\. Nothing was written\./);
  await assert.rejects(run(flash, other, makeImage(0x2133, { s: true })),
    /REFUSED: the image is for the MS2131S, the card is an MS2130\. Nothing was written\./);
  assert.ok(other.untouched());
});

test('an MS2130S or MS2131S card is refused for everything', async () => {
  for (const pid of [0x2132, 0x2133, 0x0001]) {
    const card = makeCard(0x2132);
    card.boardPid = pid;
    const image = makeImage(0x2132, { s: true });
    for (const op of [backup, verify, flash]) {
      await assert.rejects(run(op, card, image, { forced: MS2130S }), /REFUSED: this is an MS2130S or MS2131S, or their ROM loader/);
    }
    await assert.rejects(run(flash, card, makeImage(0x2130)), Refused);
    assert.ok(card.untouched());
  }
});

test('damaged images are refused before the card is touched', async () => {
  const cases = {
    'bad magic': [(f) => { f[0] = 0x3d; }, /it does not start with 3C C3/],
    'cut by one byte': [(f) => f.subarray(0, f.length - 1), /the header says 53462 bytes, the file has 53461/],
    'length field too long': [(f) => { f[2] = 0xff; }, /the header says \d+ bytes/],
    'header checksum': [(f) => { f[0x10] ^= 1; }, /the header checksum is wrong/],
    'header checksum bytes': [(f) => { f[f.length - 4] ^= 0x80; }, /the header checksum is wrong/],
    'code checksum': [(f) => { f[0x3000] ^= 1; }, /the code checksum is wrong/],
    'code checksum bytes': [(f) => { f[f.length - 1] ^= 1; }, /the code checksum is wrong/],
    'too short': [(f) => f.subarray(0, 0x33), /too short/],
    'too long': [() => new Uint8Array(FLASH_LEN + 1), /not the size of a firmware image/],
    'cut MS2130S image': [() => makeImage(0x2132, { s: true }).subarray(0, FLASH_LEN), /not a firmware image, or damaged/],
  };
  for (const [name, [damage, why]] of Object.entries(cases)) {
    const card = makeCard(0x2130);
    const before = card.flash.slice();
    const good = makeImage(0x2130);
    const image = damage(good) ?? good;
    for (const op of [flash, verify]) {
      await assert.rejects(run(op, card, image, { fileName: 'fw.bin' }), (e) => {
        assert.ok(e instanceof Refused, name);
        assert.match(e.message, why, name);
        assert.match(e.message, /^fw\.bin: not /, name);
        return true;
      });
    }
    assert.ok(card.untouched(), name);
    assert.deepEqual(card.flash, before, name);
  }
});

test("the MS2131's serial number survives", async () => {
  const sn = [1, 2, 3, 4, 5, 6, 7, 9];
  for (const kind of KINDS) {
    const image = makeImage(0x2131);
    const card = makeCard(0x2131, kind);
    card.flash.set(sn, SERIAL_ADDR);
    const r = await run(flash, card, image);
    assert.equal(r.ok, true);
    assert.equal(r.keptSerial, true);
    assert.ok(written(card, image));
    assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], sn);
    assert.equal(card.flash[SERIAL_ADDR - 1], 0xff);
    assert.equal(card.flash[SERIAL_ADDR + 8], 0xff);
    // and it is in no message
    const text = r.lines.join('\n') + r.message;
    assert.ok(r.lines.includes("Keeping the card's serial number"));
    assert.ok(!text.includes('12345679') && !/01 ?02 ?03 ?04/.test(text));
  }
});

test('a backup of another card does not replace the serial number', async () => {
  const sn = [9, 8, 7, 6, 5, 4, 3, 2];
  for (const kind of KINDS) {
    // a whole 64 KiB backup of a donor card, with the donor's serial
    const donor = new Uint8Array(FLASH_LEN).fill(0xff);
    donor.set(makeImage(0x2131));
    donor.fill(1, SERIAL_ADDR, SERIAL_ADDR + 8);
    donor[SERIAL_ADDR - 1] = 0x42;
    donor[FLASH_LEN - 1] = 0xa5;

    let card = makeCard(0x2131, kind);
    card.flash.set(sn, SERIAL_ADDR);
    assert.equal((await run(flash, card, donor)).ok, true);
    assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], sn);
    assert.equal(card.flash[FLASH_LEN - 1], 0xa5);
    // verify alone is byte-exact, and says so without showing the bytes
    const v = await run(verify, card, donor);
    assert.equal(v.ok, false);
    assert.equal(v.message, 'DIFFERENT: MS2131 serial number');
    donor.set(sn, SERIAL_ADDR);
    assert.equal((await run(verify, card, donor)).ok, true);

    // a card without a serial gets the one in the backup
    card = makeCard(0x2131, kind);
    card.flash.fill(0xff, SERIAL_ADDR, SERIAL_ADDR + 8);
    const r = await run(flash, card, donor);
    assert.equal(r.keptSerial, false);
    assert.ok(written(card, donor));
    assert.deepEqual(r.lines, ['This card has no serial number in its flash. Writing the one in the file.']);

    // ... and with a file that has none either, the log says that there is none to keep
    card = makeCard(0x2131, kind);
    card.flash.fill(0xff, SERIAL_ADDR, SERIAL_ADDR + 8);
    const plain = makeImage(0x2131);
    const none = await run(flash, card, plain);
    assert.equal(none.ok, true);
    assert.equal(none.keptSerial, false);
    assert.ok(written(card, plain));
    assert.deepEqual(none.lines, ['This card has no serial number in its flash, so there is none to keep. ' +
      'If it had one, writing your backup of this card puts it back.']);
    // an MS2130 has none by design: nothing is said
    assert.deepEqual((await run(flash, makeCard(0x2130, kind), makeImage(0x2130))).lines, []);

    // firmware so long that the serial would lie in checksummed code
    card = makeCard(0x2131, kind);
    card.flash.set(sn, SERIAL_ADDR);
    await assert.rejects(run(flash, card, makeImage(0x2131, { codeLen: 0xfd00 })),
      /REFUSED: the firmware overlaps the card's serial number/);
    assert.ok(card.untouched());
  }
});

test('a pulled cable leaves no header, and the ROM loader takes the image afterwards', async () => {
  for (const kind of KINDS) {
    const image = makeImage(0x2131);
    const card = makeCard(0x2131, kind);
    card.flash.set([4, 4, 4, 4, 4, 4, 4, 4], SERIAL_ADDR);
    card.breakAt = 100;
    await assert.rejects(run(flash, card, image), (e) => {
      assert.ok(e instanceof FlashError && !(e instanceof Refused));
      assert.equal(e.afterErase, true);
      assert.match(e.message, /writing failed: The card did not take a command/);
      assert.match(e.message, /The card may have no valid image now/);
      return true;
    });
    assert.equal(card.writes, 100);
    assert.equal(card.programmed[0], SERIAL_ADDR >> 8, "the serial's page first");
    assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], new Array(8).fill(4));
    assert.ok(card.flash.subarray(0, 256).every((b) => b === 0xff), 'no header page');
    assert.ok(!card.programmed.includes(0));

    card.breakAt = 0;
    card.replug();
    const c = await connect(card);
    assert.equal(c.info.board, null);
    assert.equal(c.info.firmware, 'rom');
    assert.equal(c.info.shape.reportId, 0);

    // the ROM loader can't say which board it is on
    await assert.rejects(run(flash, card, image), /REFUSED: the ROM loader does not say which board this is/);
    await assert.rejects(run(flash, card, image, { forced: MS2130 }), /the image is for the MS2131, the card is an MS2130/);
    assert.equal(card.erases, 1);
    assert.equal(card.writes, 100);

    const r = await run(flash, card, image, { forced: MS2131 });
    assert.equal(r.ok, true);
    assert.deepEqual(Buffer.from(card.flash.subarray(0, image.length)), Buffer.from(image));
    assert.equal(card.programmed.at(-1), 0);
    assert.equal(card.badReports, 0);
    assert.equal((await run(verify, card, image, { forced: MS2131 })).ok, true);
    // The serial's page was written first, so the break left it in the flash, also under the stock
    // firmware, whose erase takes it: the second run found and kept it.
    const serial = [...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)];
    assert.deepEqual(serial, new Array(8).fill(4));

    card.replug();
    assert.equal((await connect(card)).info.board, MS2131);
  }
});

test('a card left plugged in after a broken write can be verified and written again', async () => {
  const image = makeImage(0x2130);
  const card = makeCard(0x2130);
  card.breakAt = 100;
  await assert.rejects(run(flash, card, image), FlashError);
  card.breakAt = 0;
  card.unplugged = false; // the same session goes on: the firmware still runs from RAM
  const v = await run(verify, card, image);
  assert.equal(v.ok, false);
  assert.equal(v.at, 0);
  assert.equal((await run(flash, card, image)).ok, true);
  assert.equal((await run(verify, card, image)).ok, true);
});

test('verify finds a difference and says where', async () => {
  const image = makeImage(0x2130);
  const card = new SimCard({ pid: 0x2130, kind: 'stock' }).load(image);
  assert.equal((await run(verify, card, image)).ok, true);
  card.flash[0x2345] = image[0x2345] ^ 0x10;
  const want = image[0x2345].toString(16).padStart(2, '0');
  const got = card.flash[0x2345].toString(16).padStart(2, '0');
  const r = await run(verify, card, image);
  assert.equal(r.ok, false);
  assert.equal(r.at, 0x2345);
  assert.equal(r.message, `DIFFERENT at 0x02345: flash ${got}, image ${want}`);
  assert.ok(card.untouched());
  // of several differences the first one is reported
  card.flash[0x100] ^= 0xff;
  assert.equal((await run(verify, card, image)).at, 0x100);
});

test('a flash that does not hold what was written is reported after the write', async () => {
  const image = makeImage(0x2130);
  const card = makeCard(0x2130, 'stock');
  const device = card.hidDevice();
  await device.open();
  const info = identify(device);
  const transport = new WebHidTransport(device, info.shape);
  // a flash cell that does not take its value
  const set = transport.set.bind(transport);
  transport.set = async (cmd, ms) => {
    await set(cmd, ms);
    if (card.programmed.at(-1) === 0x40) card.flash[0x4010] = image[0x4010] ^ 1;
  };
  const r = await flash(transport, info, image, fastClock());
  assert.equal(r.ok, false);
  assert.equal(r.at, 0x4010);
});

test('the erase is waited for, and a flash that never erases stops the write', async () => {
  const image = makeImage(0x2130);
  let card = makeCard(0x2130, 'stock');
  card.busy = 2;
  assert.equal((await run(flash, card, image)).ok, true);
  assert.equal(card.busy, 0);
  assert.equal(card.early, 0);
  assert.ok(written(card, image));

  card = makeCard(0x2130, 'stock');
  card.busy = 100;
  await assert.rejects(run(flash, card, image), (e) => e.afterErase && /Timed out waiting for the flash to erase/.test(e.message));
  assert.equal(card.erases, 1);
  assert.equal(card.writes, 0);
});

test('firmware that answers with zeros is refused: no erase, no backup of zeros', async () => {
  const image = makeImage(0x2130);
  const card = makeCard(0x2130, 'old');
  for (const op of [flash, verify, backup]) {
    await assert.rejects(run(op, card, image), /REFUSED: the card answers with zeros only/);
  }
  assert.ok(card.untouched());
});

test('reports that come back shifted are noticed before anything is read or written', async () => {
  const image = makeImage(0x2130);
  const card = makeCard(0x2130);
  const device = card.hidDevice();
  await device.open();
  const info = identify(device);
  const transport = new WebHidTransport(device, info.shape);
  const get = transport.get.bind(transport);
  transport.get = async () => Uint8Array.of(1, ...(await get()).subarray(0, 7)); // an ID left in front
  for (const op of [flash, verify]) {
    await assert.rejects(op(transport, info, image, fastClock()), /REFUSED: the card runs firmware, but/);
  }
  await assert.rejects(backup(transport, info, fastClock()), Refused);
  assert.ok(card.untouched());
});

test('progress runs from the first to the last page', async () => {
  const image = makeImage(0x2130);
  const card = makeCard(0x2130);
  const seen = { Writing: [], Reading: [] };
  await run(flash, card, image, { progress: (what, done, total) => seen[what].push([done, total]) });
  const pages = Math.ceil(image.length / 256);
  for (const list of Object.values(seen)) {
    assert.deepEqual(list[0], [1, pages]);
    assert.deepEqual(list.at(-1), [pages, pages]);
    assert.equal(list.length, pages);
  }
});

test('USB IDs', () => {
  assert.deepEqual(findCard(0x345f, 0x2130), { s: false, board: MS2130 });
  assert.deepEqual(findCard(0x345f, 0x2131), { s: false, board: MS2131 });
  assert.deepEqual(findCard(0x534d, 0x2130), { s: false, board: null });
  assert.deepEqual(findCard(0x345f, 0x0001), { s: true, board: null });
  assert.equal(findCard(0x534d, 0x2109), null);
  assert.equal(findCard(0x046d, 0x2130), null);
});

test('a card in the ROM loader: does its flash hold what looks like an MS2131 serial number?', async () => {
  const look = async (card) => {
    const c = await connect(card);
    const found = await looksLikeMs2131(c.transport, c.info, c.opts);
    assert.deepEqual(c.lines, [], 'nothing is logged, least of all the number');
    assert.ok(card.untouched());
    assert.equal(card.badReports, 0);
    return found;
  };
  // what a write that broke off on open-ms213x leaves: no header, the serial number page written first
  const rom = new SimCard({ pid: 0x2131, rom: true });
  rom.flash.fill(0xff);
  rom.flash.set([0, 1, 2, 3, 4, 5, 6, 9], SERIAL_ADDR);
  assert.equal(await look(rom), true, 'only true or false comes back');
  // one byte that is no digit, or an erased flash: no hint
  rom.flash[SERIAL_ADDR + 7] = 10;
  assert.equal(await look(rom), false);
  rom.flash.fill(0xff);
  assert.equal(await look(rom), false);
  // zero fill, or a number with data after it and not erased flash: no MS2131 seen so far has that
  rom.flash.fill(0x00, SERIAL_ADDR, SERIAL_ADDR + 16);
  assert.equal(await look(rom), false, 'zero fill is not a serial number');
  rom.flash.fill(0xff);
  rom.flash.set([0, 1, 2, 3, 4, 5, 6, 9], SERIAL_ADDR);
  rom.flash[SERIAL_ADDR + 15] = 0x00;
  assert.equal(await look(rom), false, 'data after the number');
  rom.flash[SERIAL_ADDR + 15] = 0xff;
  assert.equal(await look(rom), true);
  // only one page is read for it, after the pin set-up and the first bytes
  const counted = new SimCard({ rom: true });
  counted.flash.fill(0xff);
  const c = await connect(counted);
  let pages = 0;
  const set = c.transport.set.bind(c.transport);
  c.transport.set = (cmd, ms) => { if (cmd[0] === 0xf7 && cmd[1]) pages++; assert.ok(![0xfe, 0xf8].includes(cmd[0])); return set(cmd, ms); };
  await looksLikeMs2131(c.transport, c.info, c.opts);
  assert.equal(pages, 2, 'page 0 for the check, and the page of the serial number');
  // a card that runs firmware says which board it is, and an S board is not read at all
  for (const card of [makeCard(0x2131), makeCard(0x2130, 'stock'), new SimCard({ pid: 0x2132, kind: 'stock' }), new SimCard({ pid: 1, rom: false })]) {
    const x = await connect(card);
    await assert.rejects(looksLikeMs2131(x.transport, x.info, x.opts), Refused);
  }
});

test('an MS2131 without its number gets the number of the file first of all pages', async () => {
  // What a break after a stock erase leaves: the ROM loader, no number. The backup has it.
  const file = new Uint8Array(FLASH_LEN).fill(0xff);
  file.set(makeImage(0x2131, { seed: 3 }));
  file.set([4, 6, 6, 9, 2, 0, 1, 6], SERIAL_ADDR);
  const card = new SimCard({ pid: 0x2131, rom: true });
  card.flash.fill(0xff);
  const r = await run(flash, card, file, { forced: MS2131 });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.keptSerial, false);
  assert.match(r.lines.join('\n'), /This card has no serial number in its flash\. Writing the one in the file\./);
  assert.equal(card.programmed[0], SERIAL_ADDR >> 8, 'the page with the number is the first one written');
  assert.equal(card.programmed.at(-1), 0, 'and the header page the last');
  assert.deepEqual([...card.flash.subarray(SERIAL_ADDR, SERIAL_ADDR + 8)], [4, 6, 6, 9, 2, 0, 1, 6]);
  // An MS2130 has no such page: nothing is moved to the front
  const other = new SimCard({ pid: 0x2130, rom: true });
  other.flash.fill(0xff);
  await run(flash, other, makeImage(0x2130, { seed: 3 }), { forced: MS2130 });
  assert.equal(other.programmed[0], 1);
});

test('a header with no code is not an image', async () => {
  // 3C C3 and zeros: code length 0, and both checksums of nothing are 0
  const empty = new Uint8Array(0x34);
  empty[0] = 0x3c; empty[1] = 0xc3;
  const card = new SimCard({ pid: 0x2130, rom: true });
  card.flash.fill(0xff);
  for (const op of [flash, verify]) {
    await assert.rejects(run(op, card, empty, { forced: MS2130 }),
      /not a firmware image, or damaged \(header, length or checksums\): the header says that there is no code/);
  }
  assert.ok(card.untouched());
});
