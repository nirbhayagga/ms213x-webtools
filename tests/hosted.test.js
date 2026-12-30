// SPDX-License-Identifier: MIT
// "Latest release" and "Latest main build": src/hosted.js on its own, and src/app.js with a
// stand-in for fetch(). No request leaves this process: every address the page asks is answered
// from a table, and an address that is not in the table fails the test.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { SimCard, SimHid, makeImage } from './sim.js';
import { makePage } from './page.js';
import { parseIndex, loadIndex, fetchHosted, githubDigest, HostedError, INDEX_URL } from '../src/hosted.js';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const API = 'https://api.github.com/repos/columna1/open-ms213x/releases';

const R30 = makeImage(0x2130, { seed: 11 });
const R31 = makeImage(0x2131, { seed: 12, withCatch: true });
const M30 = makeImage(0x2130, { seed: 13 });
const M31 = makeImage(0x2131, { seed: 14, withCatch: true });
const entry = (name, path, bytes) => ({ name, path, size: bytes.length, sha256: sha(bytes) });

function makeIndex() {
  return {
    generated: '2026-12-25T06:17:00.000Z',
    release: { tag: 'v0.3.0', files: {
      ms2130: entry('open_ms2130-v0.3.0.bin', 'release/open_ms2130-v0.3.0.bin', R30),
      ms2131: entry('open_ms2131-v0.3.0.bin', 'release/open_ms2131-v0.3.0.bin', R31) } },
    main: { commit: '9046e9e7aa00112233445566778899aabbccddee', date: '2026-12-25T05:12:00Z', files: {
      ms2130: entry('open_ms2130-9046e9e.bin', 'main/open_ms2130-9046e9e.bin', M30),
      ms2131: entry('open_ms2131-9046e9e.bin', 'main/open_ms2131-9046e9e.bin', M31) } },
  };
}

const githubRelease = (tag = 'v0.3.0', files = { 'open_ms2130-v0.3.0.bin': R30, 'open_ms2131-v0.3.0.bin': R31 }) => ({
  tag_name: tag,
  assets: [...Object.entries(files).map(([name, bytes]) => ({ name, size: bytes.length, digest: `sha256:${sha(bytes)}` })),
    { name: 'SHA256SUMS', size: 200, digest: `sha256:${'0'.repeat(64)}` }],
});

// Addresses that were asked without being in the table. The page treats a request that fails as
// "could not be asked", so this is checked after every test instead of relying on the throw.
const strays = [];
afterEach(() => assert.deepEqual(strays.splice(0), []));

/** fetch() from a table: address -> bytes | object (sent as JSON) | number (that HTTP status) | Error (thrown) */
function fakeFetch(table) {
  const asked = [];
  const fetchFn = async (url, init) => {
    asked.push(url);
    assert.ok(!init?.body && (init?.method ?? 'GET') === 'GET', 'the page only reads');
    if (!(url in table)) {
      strays.push(url);
      throw new Error(`the test has no answer for ${url}`);
    }
    const v = table[url];
    if (v instanceof Error) throw v;
    if (typeof v === 'number') return { ok: false, status: v, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    const bytes = v instanceof Uint8Array ? v : new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));
    return { ok: true, status: 200, json: async () => JSON.parse(new TextDecoder().decode(bytes)), arrayBuffer: async () => bytes.slice().buffer };
  };
  return { fetchFn, asked };
}

function site(over = {}) {
  return {
    [INDEX_URL]: makeIndex(),
    'firmware/release/open_ms2130-v0.3.0.bin': R30,
    'firmware/release/open_ms2131-v0.3.0.bin': R31,
    'firmware/main/open_ms2130-9046e9e.bin': M30,
    'firmware/main/open_ms2131-9046e9e.bin': M31,
    [`${API}/latest`]: githubRelease(),
    ...over,
  };
}

test('the index: what is offered, and what is left out', () => {
  const ok = parseIndex(makeIndex());
  assert.equal(ok.release.label, 'v0.3.0');
  assert.equal(ok.main.label, '9046e9e, 2026-12-25');
  assert.equal(ok.release.files.ms2131.path, 'release/open_ms2131-v0.3.0.bin');

  for (const bad of [null, 7, 'x', [], {}]) assert.deepEqual(parseIndex(bad), { release: null, main: null });

  // one section may be missing or broken without taking the other with it
  const onlyRelease = makeIndex();
  delete onlyRelease.main;
  assert.ok(parseIndex(onlyRelease).release && !parseIndex(onlyRelease).main);
  const badMain = makeIndex();
  badMain.main.commit = 'not a commit';
  assert.ok(parseIndex(badMain).release && !parseIndex(badMain).main);

  // one board may be missing
  const one = makeIndex();
  delete one.release.files.ms2130;
  assert.deepEqual(Object.keys(parseIndex(one).release.files), ['ms2131']);

  // an entry that is not as described is not offered
  const breakIt = (change) => { const i = makeIndex(); change(i.release.files.ms2130); change(i.release.files.ms2131); return parseIndex(i).release; };
  assert.equal(breakIt((f) => { f.sha256 = 'abc'; }), null);
  assert.equal(breakIt((f) => { f.sha256 = f.sha256.toUpperCase().replace(/\d/g, 'A'); }), null);
  assert.equal(breakIt((f) => { f.size = '61040'; }), null);
  assert.equal(breakIt((f) => { f.size = 70000; }), null);
  for (const path of ['../index.html', 'release/../../x.bin', '/etc/passwd', 'https://example.org/x.bin', '//example.org/x.bin',
    'release\\x.bin', 'release/x.bin?y', '', 'a//b.bin']) {
    assert.equal(breakIt((f) => { f.path = path; }), null, path);
  }
  const noTag = makeIndex();
  noTag.release.tag = '<b>v1</b>';
  assert.equal(parseIndex(noTag).release, null);
});

test('reading the index never throws', async () => {
  const good = await loadIndex(fakeFetch(site()).fetchFn);
  assert.equal(good.why, null);
  assert.equal(good.release.tag, 'v0.3.0');

  const missing = await loadIndex(fakeFetch({ [INDEX_URL]: 404 }).fetchFn);
  assert.deepEqual([missing.release, missing.main], [null, null]);
  assert.match(missing.why, /HTTP 404/);

  const html = await loadIndex(fakeFetch({ [INDEX_URL]: '<!DOCTYPE html><title>Not found</title>' }).fetchFn);
  assert.deepEqual([html.release, html.main], [null, null]);
  assert.match(html.why, /not JSON/);

  const empty = await loadIndex(fakeFetch({ [INDEX_URL]: { generated: 'x' } }).fetchFn);
  assert.match(empty.why, /no usable firmware/);

  const offline = await loadIndex(fakeFetch({ [INDEX_URL]: new TypeError('Failed to fetch') }).fetchFn);
  assert.match(offline.why, /could not be read/);
});

test('a release image is checked against the index and against GitHub', async () => {
  const index = parseIndex(makeIndex());
  const { fetchFn, asked } = fakeFetch(site());
  const got = await fetchHosted(index, 'release', 'MS2131', { fetchFn });
  assert.deepEqual(Buffer.from(got.bytes), Buffer.from(R31));
  assert.equal(got.name, 'open_ms2131-v0.3.0.bin');
  assert.equal(got.version, 'v0.3.0');
  assert.equal(got.check, 'Passed. The checksum matches the release on GitHub.');
  assert.deepEqual(got.notes, []);
  assert.deepEqual(asked, ['firmware/release/open_ms2131-v0.3.0.bin', `${API}/latest`]);

  // the other board gets the other file
  const other = await fetchHosted(index, 'release', 'MS2130', { fetchFn });
  assert.deepEqual(Buffer.from(other.bytes), Buffer.from(R30));
});

test('a main build is checked against the index only, and GitHub is not asked', async () => {
  const { fetchFn, asked } = fakeFetch(site());
  const got = await fetchHosted(parseIndex(makeIndex()), 'main', 'MS2130', { fetchFn });
  assert.deepEqual(Buffer.from(got.bytes), Buffer.from(M30));
  assert.equal(got.version, '9046e9e, 2026-12-25');
  assert.equal(got.check, "Passed. The checksum matches this page's list.");
  assert.deepEqual(asked, ['firmware/main/open_ms2130-9046e9e.bin']);
});

const PRE = 'v0.4.0-pre.1';
/** An index whose main build is a pinned pre-release, as scripts/fetch-firmware.mjs writes it from pinned/ */
function taggedIndex() {
  const index = makeIndex();
  index.main = { commit: '3d2f156fa570df46b8dabf25988ec6c53e71ff44', date: '2026-12-28T18:28:22Z', pinned: true, tag: PRE, files: {
    ms2130: entry(`open_ms2130-${PRE}.bin`, `main/open_ms2130-${PRE}.bin`, M30),
    ms2131: entry(`open_ms2131-${PRE}.bin`, `main/open_ms2131-${PRE}.bin`, M31) } };
  return index;
}
const taggedSite = (over = {}) => ({
  [INDEX_URL]: taggedIndex(),
  [`firmware/main/open_ms2130-${PRE}.bin`]: M30,
  [`firmware/main/open_ms2131-${PRE}.bin`]: M31,
  [`${API}/tags/${PRE}`]: githubRelease(PRE, { [`open_ms2130-${PRE}.bin`]: M30, [`open_ms2131-${PRE}.bin`]: M31 }),
  ...over,
});

test('a pinned pre-release has a tag, so it is checked against GitHub too', async () => {
  const index = parseIndex(taggedIndex());
  const { fetchFn, asked } = fakeFetch(taggedSite());
  const got = await fetchHosted(index, 'main', 'MS2131', { fetchFn });
  assert.deepEqual(Buffer.from(got.bytes), Buffer.from(M31));
  assert.equal(got.version, 'v0.4.0-pre.1, 2026-12-28');
  assert.equal(got.check, 'Passed. The checksum matches the pre-release on GitHub.');
  assert.deepEqual(got.notes, []);
  // by its tag at once: GitHub's "latest" is never a pre-release and would only be called newer
  assert.deepEqual(asked, [`firmware/main/open_ms2131-${PRE}.bin`, `${API}/tags/${PRE}`]);

  // GitHub has another file under that name: not used
  const other = taggedSite({ [`${API}/tags/${PRE}`]: githubRelease(PRE, { [`open_ms2131-${PRE}.bin`]: R31 }) });
  await assert.rejects(fetchHosted(index, 'main', 'MS2131', { fetchFn: fakeFetch(other).fetchFn }),
    (e) => e instanceof HostedError && /isn't the file GitHub has for v0\.4\.0-pre\.1, so it won't be used/.test(e.message));

  // GitHub does not answer, does not know the tag, or lists no checksum: used, and the check says that it was skipped
  const cases = {
    unreachable: [new TypeError('Failed to fetch'), /skipped: GitHub could not be asked \(Failed to fetch\)/],
    'rate limited': [403, /skipped: GitHub could not be asked \(HTTP 403\)/],
    'no such tag': [404, /skipped: GitHub could not be asked \(HTTP 404\)/],
    'no digest listed': [{ tag_name: PRE, assets: [{ name: `open_ms2131-${PRE}.bin`, size: M31.length }] }, /GitHub lists no checksum for this file/],
  };
  for (const [name, [answer, note]] of Object.entries(cases)) {
    const t = fakeFetch(taggedSite({ [`${API}/tags/${PRE}`]: answer }));
    const skipped = await fetchHosted(index, 'main', 'MS2131', { fetchFn: t.fetchFn });
    assert.deepEqual(Buffer.from(skipped.bytes), Buffer.from(M31), name);
    assert.equal(skipped.check, "Passed. The checksum matches this page's list. The second check against GitHub was skipped.", name);
    assert.match(skipped.notes.join('\n'), note, name);
    assert.ok(!t.asked.includes(`${API}/latest`), name);
  }

  // a pinned build of main without a tag is no release on GitHub: not asked, as before
  const untagged = taggedIndex();
  delete untagged.main.tag;
  const plain = fakeFetch(taggedSite({ [INDEX_URL]: untagged }));
  const main = await fetchHosted(parseIndex(untagged), 'main', 'MS2130', { fetchFn: plain.fetchFn });
  assert.equal(main.check, "Passed. The checksum matches this page's list.");
  assert.deepEqual(plain.asked, [`firmware/main/open_ms2130-${PRE}.bin`]);
});

test('a download that does not match is turned down', async () => {
  const index = parseIndex(makeIndex());
  const flipped = R31.slice();
  flipped[0x4000] ^= 1;
  const refuses = (table, pattern, channel = 'release') => assert.rejects(
    fetchHosted(index, channel, 'MS2131', { fetchFn: fakeFetch(site(table)).fetchFn }),
    (e) => e instanceof HostedError && pattern.test(e.message));

  // one bit differs from what the index says
  await refuses({ 'firmware/release/open_ms2131-v0.3.0.bin': flipped }, /doesn't match its checksum, so it won't be used/);
  // cut short
  await refuses({ 'firmware/release/open_ms2131-v0.3.0.bin': R31.subarray(0, 4096) }, /doesn't match its checksum/);
  await refuses({ 'firmware/main/open_ms2131-9046e9e.bin': M30 }, /doesn't match its checksum/, 'main');
  // not there
  await refuses({ 'firmware/release/open_ms2131-v0.3.0.bin': 404 }, /Couldn't download open_ms2131-v0\.3\.0\.bin \(HTTP 404\)/);
  await refuses({ 'firmware/release/open_ms2131-v0.3.0.bin': new TypeError('Failed to fetch') }, /Couldn't download/);

  // the page's host serves an index and a file that agree with each other, but not with GitHub
  const swapped = makeIndex();
  swapped.release.files.ms2131 = entry('open_ms2131-v0.3.0.bin', 'release/open_ms2131-v0.3.0.bin', flipped);
  await assert.rejects(
    fetchHosted(parseIndex(swapped), 'release', 'MS2131', { fetchFn: fakeFetch(site({ 'firmware/release/open_ms2131-v0.3.0.bin': flipped })).fetchFn }),
    (e) => e instanceof HostedError && /isn't the file GitHub has for v0\.3\.0, so it won't be used/.test(e.message));

  // no image for this board, no such channel, no way to hash
  const one = makeIndex();
  delete one.release.files.ms2131;
  await assert.rejects(fetchHosted(parseIndex(one), 'release', 'MS2131', { fetchFn: fakeFetch({}).fetchFn }), /no release for the MS2131/);
  await assert.rejects(fetchHosted({ release: null, main: null }, 'main', 'MS2131', { fetchFn: fakeFetch({}).fetchFn }), /no main build to offer/);
  await assert.rejects(fetchHosted(index, 'main', 'MS2131', { fetchFn: fakeFetch(site()).fetchFn, subtle: null }), HostedError);
});

test('GitHub not answering does not block, and the result says that the check was skipped', async () => {
  const index = parseIndex(makeIndex());
  const cases = {
    unreachable: [new TypeError('Failed to fetch'), /skipped: GitHub could not be asked \(Failed to fetch\)/],
    'rate limited': [403, /skipped: GitHub could not be asked \(HTTP 403\)/],
    'no digest listed': [{ tag_name: 'v0.3.0', assets: [{ name: 'open_ms2131-v0.3.0.bin', size: R31.length }] }, /GitHub lists no checksum for this file/],
    'not what was expected': [{ tag_name: 'v0.3.0', assets: 'none' }, /GitHub lists no checksum/],
  };
  for (const [name, [answer, note]] of Object.entries(cases)) {
    const got = await fetchHosted(index, 'release', 'MS2131', { fetchFn: fakeFetch(site({ [`${API}/latest`]: answer })).fetchFn });
    assert.deepEqual(Buffer.from(got.bytes), Buffer.from(R31), name);
    assert.equal(got.check, "Passed. The checksum matches this page's list. The second check against GitHub was skipped.", name);
    assert.match(got.notes.join('\n'), note, name);
  }
});

test('a newer release on GitHub: the page says so and checks against its own tag', async () => {
  const table = site({
    [`${API}/latest`]: githubRelease('v0.4.0', { 'open_ms2130-v0.4.0.bin': M30, 'open_ms2131-v0.4.0.bin': M31 }),
    [`${API}/tags/v0.3.0`]: githubRelease(),
  });
  const got = await fetchHosted(parseIndex(makeIndex()), 'release', 'MS2131', { fetchFn: fakeFetch(table).fetchFn });
  assert.equal(got.check, 'Passed. The checksum matches the release on GitHub.');
  assert.deepEqual(got.notes, ["GitHub's latest release is v0.4.0; this page still has v0.3.0."]);

  const d = await githubDigest('v0.3.0', 'open_ms2131-v0.3.0.bin', fakeFetch({ ...table, [`${API}/tags/v0.3.0`]: 404 }).fetchFn);
  assert.equal(d.sha256, null);
});

// ---- the page ----

const outcomes = ['restarted', 'replug', 'check', 'refused', 'trouble', 'broken', 'unread', 'mismatch', 'rom'];
let instance = 0;

/** A fresh copy of the page's script on a fresh page, with one simulated card and this table for fetch() */
async function openPage(table, card) {
  const page = makePage();
  const hid = new SimHid({ realTime: true, leaveMs: 20, backMs: 60 });
  hid.plug(card, false);
  const { fetchFn, asked } = fakeFetch(table);
  globalThis.document = { getElementById: page.$ };
  globalThis.window = { isSecureContext: true, addEventListener() {}, confirm: () => true };
  Object.defineProperty(globalThis, 'navigator', { value: { hid }, configurable: true });
  globalThis.fetch = fetchFn;
  await import(`../src/app.js?hosted=${++instance}`);
  await new Promise((r) => { setTimeout(r, 5); }); // the index is asked for in the background
  const $ = page.$;
  const pick = (source) => { for (const s of ['file', 'release', 'main']) $(`src-${s}`).checked = s === source; return $(`src-${source}`).fire('change'); };
  const tick = (id, on) => { $(id).checked = on; return $(id).fire('change'); };
  return { $, page, asked, pick, tick, shownOutcome: () => outcomes.filter((k) => !$(`out-${k}`).hidden) };
}

const realFetch = globalThis.fetch;
function closePage() {
  globalThis.fetch = realFetch;
  delete globalThis.document;
  delete globalThis.window;
}

test('page: without an index both choices stay off and a file from the disk works as before', async () => {
  for (const [name, answer] of Object.entries({ missing: 404, malformed: '{ "release": ', 'not an index': { release: { tag: 'v0.3.0', files: {} } },
    offline: new TypeError('Failed to fetch') })) {
    const card = new SimCard({ pid: 0x2131, kind: 'open' }).load(makeImage(0x2131, { seed: 7 }));
    const { $, asked } = await openPage({ [INDEX_URL]: answer }, card);
    try {
      for (const source of ['release', 'main']) {
        assert.equal($(`src-${source}`).disabled, true, name);
        assert.equal($(`label-${source}`).className, 'source is-off', name);
        assert.equal($(`tag-${source}`).textContent, 'not available here', name);
      }
      assert.equal($('src-file').checked, true);
      assert.equal($('file-row').hidden, false);
      assert.match($('log').textContent, /No firmware to download from this page: /);

      await $('connect').click();
      assert.equal($('card-status').textContent, 'MS2131, running open-ms213x');
      assert.equal($('image-status').textContent, 'No file chosen yet.');
      $('image').files = [{ name: 'new.bin', arrayBuffer: async () => R31.buffer.slice(0) }];
      await $('image').fire('change');
      assert.match($('image-status').textContent, /^new\.bin: \d+ bytes, valid image, for the MS2131\.$/);
      assert.equal($('image-check').textContent, 'Passed');
      $('have-backup').checked = true;
      await $('have-backup').fire('change');
      assert.equal($('flash').disabled, false);
      assert.deepEqual(asked, [INDEX_URL], name);
    } finally {
      closePage();
    }
  }
});

test('page: a pinned main build is called tested, not latest', async () => {
  const index = makeIndex();
  index.main.pinned = true;
  assert.equal(parseIndex(index).main.pinned, true);
  assert.equal(parseIndex(makeIndex()).main.pinned, false);
  for (const not of ['true', 1, {}]) {
    const other = makeIndex();
    other.main.pinned = not;
    assert.equal(parseIndex(other).main.pinned, false);
  }
  const card = new SimCard({ pid: 0x2131, kind: 'open' }).load(makeImage(0x2131, { seed: 7 }));
  const { $, pick } = await openPage(site({ [INDEX_URL]: index }), card);
  try {
    assert.equal($('title-main').textContent, 'Tested main build');
    assert.match($('hint-main').textContent, /tried on real MS2130 and MS2131 cards .* Not an official release\./);
    assert.equal($('tag-main').textContent, '9046e9e, 2026-12-25');
    assert.match($('log').textContent, /This page offers release v0\.3\.0 and tested main build 9046e9e, 2026-12-25\./);
    await $('connect').click();
    await pick('main');
    assert.match($('image-status').textContent, /^Tested main build 9046e9e, 2026-12-25: open_ms2131-9046e9e\.bin, /);
  } finally {
    closePage();
  }
});

test('page: a pinned pre-release is called a tested pre-release and shown by its tag', async () => {
  const tagged = () => {
    const index = makeIndex();
    index.main = { commit: '3d2f156fa570df46b8dabf25988ec6c53e71ff44', date: '2026-12-28T18:28:22Z', pinned: true, tag: 'v0.4.0-pre.1', files: {
      ms2130: entry('open_ms2130-v0.4.0-pre.1.bin', 'main/open_ms2130-v0.4.0-pre.1.bin', M30),
      ms2131: entry('open_ms2131-v0.4.0-pre.1.bin', 'main/open_ms2131-v0.4.0-pre.1.bin', M31) } };
    return index;
  };
  const main = parseIndex(tagged()).main;
  assert.equal(main.tag, 'v0.4.0-pre.1');
  assert.equal(main.label, 'v0.4.0-pre.1, 2026-12-28');
  assert.equal(main.pinned, true);
  // no tag, a tag that is not one, or a tag on a build that is not pinned: the commit as before
  assert.equal(parseIndex(makeIndex()).main.tag, null);
  for (const change of [(m) => { m.tag = 'v0.4.0 pre'; }, (m) => { m.tag = 4; }, (m) => { delete m.tag; }, (m) => { delete m.pinned; }]) {
    const other = tagged();
    change(other.main);
    assert.equal(parseIndex(other).main.tag, null);
    assert.equal(parseIndex(other).main.label, '3d2f156, 2026-12-28');
  }
  const undated = tagged();
  delete undated.main.date;
  assert.equal(parseIndex(undated).main.label, 'v0.4.0-pre.1');

  const card = new SimCard({ pid: 0x2131, kind: 'open' }).load(makeImage(0x2131, { seed: 7 }));
  const table = taggedSite({ [INDEX_URL]: tagged() });
  const { $, asked, pick } = await openPage(table, card);
  try {
    assert.equal($('title-main').textContent, 'Tested pre-release');
    assert.equal($('hint-main').textContent, 'A pre-release of open-ms213x, newer than the release, and tried on real MS2130 and MS2131 cards before it was put here. Not a final release.');
    assert.equal($('tag-main').textContent, 'v0.4.0-pre.1, 2026-12-28');
    assert.match($('log').textContent, /This page offers release v0\.3\.0 and tested pre-release v0\.4\.0-pre\.1, 2026-12-28\./);
    await $('connect').click();
    await pick('main');
    assert.match($('image-status').textContent, /^Tested pre-release v0\.4\.0-pre\.1, 2026-12-28: open_ms2131-v0\.4\.0-pre\.1\.bin, /);
    assert.equal($('image-check').textContent, 'Passed. The checksum matches the pre-release on GitHub.');
    assert.deepEqual(asked, [INDEX_URL, 'firmware/main/open_ms2131-v0.4.0-pre.1.bin', `${API}/tags/v0.4.0-pre.1`],
      'a pre-release has a tag: GitHub is asked for its checksum, by that tag');
  } finally {
    closePage();
  }
});

test('page: the latest release is downloaded for the connected board, checked and written', async () => {
  const card = new SimCard({ pid: 0x2131, kind: 'open' }).load(makeImage(0x2131, { seed: 7 }));
  const { $, asked, pick, tick, shownOutcome } = await openPage(site(), card);
  try {
    assert.equal($('src-release').disabled, false);
    assert.equal($('src-main').disabled, false);
    assert.equal($('label-release').className, 'source');
    assert.equal($('tag-release').textContent, 'v0.3.0');
    assert.equal($('tag-main').textContent, '9046e9e, 2026-12-25');
    assert.match($('log').textContent, /This page offers release v0\.3\.0 and main build 9046e9e, 2026-12-25\./);
    assert.deepEqual(asked, [INDEX_URL], 'nothing is downloaded before it is chosen');
    assert.equal($('title-main').textContent, 'Latest main build');
    assert.equal($('hint-main').textContent, 'Newest fixes, less tested.');

    await $('connect').click();
    await pick('release');
    assert.equal($('file-row').hidden, true);
    assert.equal($('image-status').textContent, `Latest release v0.3.0: open_ms2131-v0.3.0.bin, ${R31.length} bytes, valid image, for the MS2131.`);
    assert.equal($('image-status').className, 'summary');
    assert.equal($('image-board').textContent, 'MS2131');
    assert.equal($('image-check').textContent, 'Passed. The checksum matches the release on GitHub.');
    assert.equal($('image-start').textContent, 'The card can restart by itself');
    assert.deepEqual(asked, [INDEX_URL, 'firmware/release/open_ms2131-v0.3.0.bin', `${API}/latest`]);

    // the backup gate and the board check are the same as for a file
    assert.equal($('flash').disabled, true);
    assert.match($('flash-hint').textContent, /Back up first/);
    await tick('have-backup', true);
    assert.equal($('flash').disabled, false);
    assert.equal($('flash-hint').textContent, 'Ready to write open_ms2131-v0.3.0.bin to the MS2131.');
    await tick('restart-opt', false);
    await $('flash').click();
    assert.deepEqual(shownOutcome(), ['replug']);
    assert.deepEqual(Buffer.from(card.flash.subarray(0, R31.length)), Buffer.from(R31));

    // the main build instead: another download, GitHub is not asked again
    asked.length = 0;
    await pick('main');
    assert.equal($('image-status').textContent, `Latest main build 9046e9e, 2026-12-25: open_ms2131-9046e9e.bin, ${M31.length} bytes, valid image, for the MS2131.`);
    assert.equal($('image-check').textContent, "Passed. The checksum matches this page's list.");
    assert.deepEqual(asked, ['firmware/main/open_ms2131-9046e9e.bin']);

    // back to a file: nothing is chosen until a file is
    await pick('file');
    assert.equal($('file-row').hidden, false);
    assert.equal($('image-status').textContent, 'No file chosen yet.');
    assert.equal($('flash').disabled, true);
  } finally {
    closePage();
  }
});

test('page: a download that fails a check blocks the write', async () => {
  const flipped = R31.slice();
  flipped[0x4000] ^= 1;
  const swapped = makeIndex();
  swapped.release.files.ms2131 = entry('open_ms2131-v0.3.0.bin', 'release/open_ms2131-v0.3.0.bin', flipped);
  // an image for the other board under this board's name, with an index and a GitHub digest that agree with it
  const wrongBoard = makeIndex();
  wrongBoard.release.files.ms2131 = entry('open_ms2131-v0.3.0.bin', 'release/open_ms2131-v0.3.0.bin', R30);
  const notAnImage = new Uint8Array(4096).fill(0x41);
  const junk = makeIndex();
  junk.main.files.ms2131 = entry('open_ms2131-9046e9e.bin', 'main/open_ms2131-9046e9e.bin', notAnImage);

  const cases = [
    ['differs from the index', 'release', site({ 'firmware/release/open_ms2131-v0.3.0.bin': flipped }), /doesn't match its checksum, so it won't be used/],
    ['differs from GitHub', 'release', site({ [INDEX_URL]: swapped, 'firmware/release/open_ms2131-v0.3.0.bin': flipped }), /isn't the file GitHub has for v0\.3\.0/],
    ['for the other board', 'release', site({ [INDEX_URL]: wrongBoard, 'firmware/release/open_ms2131-v0.3.0.bin': R30,
      [`${API}/latest`]: githubRelease('v0.3.0', { 'open_ms2131-v0.3.0.bin': R30 }) }), /is for the MS2130, so it won't be used for this MS2131/],
    ['not an image', 'main', site({ [INDEX_URL]: junk, 'firmware/main/open_ms2131-9046e9e.bin': notAnImage }), /not a firmware image, or damaged/],
    ['not there', 'main', site({ 'firmware/main/open_ms2131-9046e9e.bin': 404 }), /Couldn't download open_ms2131-9046e9e\.bin \(HTTP 404\)/],
  ];
  for (const [name, channel, table, message] of cases) {
    const card = new SimCard({ pid: 0x2131, kind: 'open' }).load(makeImage(0x2131, { seed: 7 }));
    const { $, pick, tick } = await openPage(table, card);
    try {
      await $('connect').click();
      await tick('have-backup', true);
      await pick(channel);
      assert.match($('image-status').textContent, message, name);
      assert.equal($('image-status').className, 'summary bad', name);
      assert.equal($('image-facts').hidden, true, name);
      assert.equal($('flash').disabled, true, name);
      assert.equal($('verify').disabled, true, name);
      assert.equal($('body-4').hidden, true, name);
      await $('flash').click(); // the stand-in lets a click through an off button: still nothing to write
      assert.ok(card.untouched(), name);
    } finally {
      closePage();
    }
  }
});

test('page: GitHub not answering does not block the write', async () => {
  for (const answer of [new TypeError('Failed to fetch'), 403]) {
    const card = new SimCard({ pid: 0x2130, kind: 'stock' }).load(makeImage(0x2130, { seed: 7 }));
    const { $, pick, tick, shownOutcome } = await openPage(site({ [`${API}/latest`]: answer }), card);
    try {
      await $('connect').click();
      await tick('have-backup', true);
      await pick('release');
      assert.match($('image-status').textContent, /^Latest release v0\.3\.0: open_ms2130-v0\.3\.0\.bin, \d+ bytes, valid image, for the MS2130\.$/);
      assert.equal($('image-check').textContent, "Passed. The checksum matches this page's list. The second check against GitHub was skipped.");
      assert.match($('log').textContent, /The check against GitHub was skipped: GitHub could not be asked/);
      assert.equal($('flash').disabled, false);
      await $('flash').click();
      assert.deepEqual(shownOutcome(), ['replug']);
      assert.deepEqual(Buffer.from(card.flash.subarray(0, R30.length)), Buffer.from(R30));
    } finally {
      closePage();
    }
  }
});

test('page: a card in the ROM loader gets the image for the board that was chosen', async () => {
  const card = new SimCard({ pid: 0x2130, rom: true });
  const { $, asked, pick, tick } = await openPage(site(), card);
  try {
    await $('connect').click();
    assert.match($('card-status').textContent, /^ROM loader/);
    await tick('have-backup', true);
    await pick('release');
    assert.equal($('image-status').textContent, 'Choose the board first (step 1).');
    assert.equal($('flash').disabled, true);
    assert.deepEqual(asked, [INDEX_URL], 'nothing is downloaded before the board is known');

    $('board').value = 'MS2130';
    await $('board').fire('change');
    assert.match($('image-status').textContent, /open_ms2130-v0\.3\.0\.bin, \d+ bytes, valid image, for the MS2130\.$/);
    assert.equal($('flash').disabled, false);

    // the other board after all: the other file, the first one is not kept
    $('board').value = 'MS2131';
    await $('board').fire('change');
    assert.match($('image-status').textContent, /open_ms2131-v0\.3\.0\.bin, \d+ bytes, valid image, for the MS2131\.$/);
    assert.equal($('image-warn').hidden, true);
    assert.deepEqual(asked.filter((u) => u.startsWith('firmware/release/')),
      ['firmware/release/open_ms2130-v0.3.0.bin', 'firmware/release/open_ms2131-v0.3.0.bin']);
  } finally {
    closePage();
  }
});
