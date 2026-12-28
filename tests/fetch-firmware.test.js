// SPDX-License-Identifier: MIT
// The parts of scripts/fetch-firmware.mjs that need no network: what it picks from GitHub's
// answers, the checks on a downloaded image, and the index it writes. Importing the script does
// not run it.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeImage } from './sim.js';
import { parseIndex } from '../src/hosted.js';
import { sha256, parseSha256Sums, pickReleaseAssets, sumFor, checkImage, pickRun, pickArtifact, buildIndex, outDir, writeOut, readPinned,
  pinnedIfNewer, API }
  from '../scripts/fetch-firmware.mjs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPinned, pinArgs, main as pinMain } from '../scripts/pin-main.mjs';

const I30 = Buffer.from(makeImage(0x2130, { seed: 21 }));
const I31 = Buffer.from(makeImage(0x2131, { seed: 22 }));
const DL = 'https://github.com/columna1/open-ms213x/releases/download/v0.3.0/';
const asset = (name, bytes) => ({ name, size: bytes.length, digest: `sha256:${sha256(bytes)}`, browser_download_url: DL + name });
const sumsText = `${sha256(I30)}  open_ms2130-v0.3.0.bin\n${sha256(I31)}  open_ms2131-v0.3.0.bin\n`;
const release = () => ({
  tag_name: 'v0.3.0',
  assets: [asset('open_ms2130-v0.3.0.bin', I30), asset('open_ms2131-v0.3.0.bin', I31), asset('SHA256SUMS', Buffer.from(sumsText)),
    asset('open-ms2130-flash.exe', Buffer.from('MZ')), asset('open-ms2130-ctl.exe', Buffer.from('MZ'))],
});

test('SHA256SUMS is read as sha256sum writes it', () => {
  assert.equal(sha256(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const sums = parseSha256Sums(`${sumsText}\r\n${'A'.repeat(64)} *./binary.bin\nnot a line\nabc  short.bin\n`);
  assert.deepEqual(sums, {
    'open_ms2130-v0.3.0.bin': sha256(I30),
    'open_ms2131-v0.3.0.bin': sha256(I31),
    'binary.bin': 'a'.repeat(64),
  });
  assert.equal(sumFor(sums, 'open_ms2131-v0.3.0.bin', 'ms2131'), sha256(I31));
  // a SHA256SUMS that names the files without the version
  const plain = parseSha256Sums(`${sha256(I30)}  open_ms2130.bin\n${sha256(I31)}  open_ms2131.bin\n`);
  assert.equal(sumFor(plain, 'open_ms2131-v0.3.0.bin', 'ms2131'), sha256(I31));
  assert.equal(sumFor(plain, 'open_ms2130-v0.3.0.bin', 'ms2130'), sha256(I30));
  assert.equal(sumFor({}, 'open_ms2130-v0.3.0.bin', 'ms2130'), null);
});

test('the two board images and SHA256SUMS are picked from a release', () => {
  const picked = pickReleaseAssets(release());
  assert.equal(picked.tag, 'v0.3.0');
  assert.deepEqual(picked.files.ms2131, { name: 'open_ms2131-v0.3.0.bin', size: I31.length, sha256: sha256(I31), url: `${DL}open_ms2131-v0.3.0.bin` });
  assert.equal(picked.files.ms2130.name, 'open_ms2130-v0.3.0.bin');
  assert.equal(picked.sums.url, `${DL}SHA256SUMS`);

  const without = (name) => { const r = release(); r.assets = r.assets.filter((a) => a.name !== name); return r; };
  assert.throws(() => pickReleaseAssets(without('open_ms2131-v0.3.0.bin')), /expected one open_ms2131-\*\.bin, found 0/);
  assert.throws(() => pickReleaseAssets(without('SHA256SUMS')), /no SHA256SUMS/);
  const twice = release();
  twice.assets.push(asset('open_ms2130-v0.3.0-debug.bin', I30));
  assert.throws(() => pickReleaseAssets(twice), /expected one open_ms2130-\*\.bin, found 2/);
  const noDigest = release();
  delete noDigest.assets[0].digest;
  assert.throws(() => pickReleaseAssets(noDigest), /no sha256 for open_ms2130-v0\.3\.0\.bin/);
  const elsewhere = release();
  elsewhere.assets[1].browser_download_url = 'https://example.org/open_ms2131-v0.3.0.bin';
  assert.throws(() => pickReleaseAssets(elsewhere), /unexpected download address/);
  // the repository's name before 2026-12-28: GitHub redirects it, the script does not take it
  const oldName = release();
  for (const a of oldName.assets) a.browser_download_url = a.browser_download_url.replace('/columna1/open-ms213x/', '/columna1/open-ms2130/');
  assert.equal(oldName.assets[0].browser_download_url, 'https://github.com/columna1/open-ms2130/releases/download/v0.3.0/open_ms2130-v0.3.0.bin');
  assert.throws(() => pickReleaseAssets(oldName), /open_ms2130-v0\.3\.0\.bin: unexpected download address/);
  const newName = pickReleaseAssets(release());
  assert.equal(newName.files.ms2130.url, 'https://github.com/columna1/open-ms213x/releases/download/v0.3.0/open_ms2130-v0.3.0.bin');
  assert.equal(newName.sums.url, 'https://github.com/columna1/open-ms213x/releases/download/v0.3.0/SHA256SUMS');
  assert.throws(() => pickReleaseAssets({ assets: [] }), /no usable tag name/);
  assert.throws(() => pickReleaseAssets({ message: 'API rate limit exceeded' }), /no usable tag name/);
});

test('a downloaded image must match every checksum, be an image, and be for its board', () => {
  const both = { 'the GitHub API': sha256(I31), SHA256SUMS: sha256(I31) };
  assert.equal(checkImage(I31, 'open_ms2131-v0.3.0.bin', 'ms2131', { size: I31.length, sha256: both }), sha256(I31));

  assert.throws(() => checkImage(I31, 'x.bin', 'ms2131', { size: I31.length + 1, sha256: both }), /bytes, expected/);
  assert.throws(() => checkImage(I31, 'x.bin', 'ms2131', { sha256: { ...both, SHA256SUMS: sha256(I30) } }), /does not match SHA256SUMS/);
  assert.throws(() => checkImage(I31, 'x.bin', 'ms2131', { sha256: { ...both, 'the GitHub API': sha256(I30) } }), /does not match the GitHub API/);
  assert.throws(() => checkImage(I31, 'x.bin', 'ms2131', { sha256: { ...both, SHA256SUMS: null } }), /SHA256SUMS has no checksum for it/);
  // the MS2130 image under the MS2131's name, with checksums that agree with it
  assert.throws(() => checkImage(I30, 'open_ms2131.bin', 'ms2131', { sha256: { SHA256SUMS: sha256(I30) } }), /the image is for ms2130, not for the ms2131/);
  const page = Buffer.from('<!DOCTYPE html><title>Not Found</title>'.padEnd(200));
  assert.throws(() => checkImage(page, 'x.bin', 'ms2130', { sha256: { SHA256SUMS: sha256(page) } }), /not a firmware image/);
  const damaged = Buffer.from(I30);
  damaged[0x900] ^= 0xff;
  assert.throws(() => checkImage(damaged, 'x.bin', 'ms2130', { sha256: { SHA256SUMS: sha256(damaged) } }), /checksum is wrong/);
});

test('the newest successful push run on main, and its firmware artifact', () => {
  const sha = (c) => c.repeat(40);
  const runs = { workflow_runs: [
    { id: 5, head_branch: 'main', event: 'push', conclusion: 'failure', head_sha: sha('5') },
    { id: 4, head_branch: 'fix-x', event: 'pull_request', conclusion: 'success', head_sha: sha('4') },
    { id: 3, head_branch: 'main', event: 'push', conclusion: 'success', head_sha: sha('3') },
    { id: 2, head_branch: 'main', event: 'push', conclusion: 'success', head_sha: sha('2') },
  ] };
  assert.equal(pickRun(runs).id, 3);
  assert.equal(pickRun({ workflow_runs: [] }), null);
  assert.equal(pickRun({ message: 'Bad credentials' }), null);

  const url = `${API}/actions/artifacts/77/zip`;
  const artifacts = { artifacts: [
    { name: 'open-ms2130-ctl.exe', expired: false, archive_download_url: `${API}/actions/artifacts/76/zip` },
    { name: 'open-ms2130-firmware', expired: false, archive_download_url: url },
  ] };
  assert.equal(pickArtifact(artifacts).archive_download_url, url);
  assert.equal(pickArtifact({ artifacts: [{ ...artifacts.artifacts[1], expired: true }] }), null);
  assert.equal(pickArtifact({ artifacts: [{ ...artifacts.artifacts[1], archive_download_url: 'https://example.org/a.zip' }] }), null);
  assert.equal(pickArtifact({}), null);
});

test('the index it writes is one the page accepts', () => {
  const commit = '9046e9e7aa00112233445566778899aabbccddee';
  const files = { ms2130: { name: 'open_ms2130-v0.3.0.bin', bytes: I30 }, ms2131: { name: 'open_ms2131-v0.3.0.bin', bytes: I31 } };
  const fromZip = { ms2130: { name: 'open_ms2130.bin', bytes: I31 }, ms2131: { name: 'open_ms2131.bin', bytes: I30 } };
  const { index, writes } = buildIndex({ release: { tag: 'v0.3.0', files }, main: { commit, date: '2026-12-25T05:12:00Z', files: fromZip },
    now: new Date('2026-12-25T06:17:00Z') });

  assert.equal(index.generated, '2026-12-25T06:17:00.000Z');
  assert.deepEqual(index.release.files.ms2131, { name: 'open_ms2131-v0.3.0.bin', path: 'release/open_ms2131-v0.3.0.bin', size: I31.length, sha256: sha256(I31) });
  assert.equal(index.main.commit, commit);
  assert.deepEqual(index.main.files.ms2130, { name: 'open_ms2130-9046e9e.bin', path: 'main/open_ms2130-9046e9e.bin', size: I31.length, sha256: sha256(I31) });
  assert.deepEqual(writes.map((w) => w.path), ['release/open_ms2130-v0.3.0.bin', 'release/open_ms2131-v0.3.0.bin',
    'main/open_ms2130-9046e9e.bin', 'main/open_ms2131-9046e9e.bin']);
  for (const w of writes) assert.ok(Buffer.isBuffer(w.bytes) && w.bytes.length > 1000);

  const seen = parseIndex(JSON.parse(JSON.stringify(index)));
  assert.equal(seen.release.label, 'v0.3.0');
  assert.equal(seen.main.label, '9046e9e, 2026-12-25');
  assert.deepEqual(seen.release.files, index.release.files);
  assert.deepEqual(seen.main.files, index.main.files);

  // without a main build (no token, or it failed) there is no main section
  const only = buildIndex({ release: { tag: 'v0.3.0', files } });
  assert.deepEqual(Object.keys(only.index), ['generated', 'release']);
  assert.equal(parseIndex(only.index).main, null);
});

test('the folder is replaced as a whole, or not at all', () => {
  assert.equal(outDir([], '/page'), '/page/firmware');
  assert.equal(outDir(['--out', '/srv/fw'], '/page'), '/srv/fw');
  for (const bad of [['--out'], ['--help'], ['fw'], ['--out', '--force'], ['--out', 'a', 'b']]) {
    assert.throws(() => outDir(bad, '/page'), /^Error: usage:/, bad.join(' '));
  }

  const work = mkdtempSync(join(tmpdir(), 'fetch-firmware-test-'));
  try {
    const out = join(work, 'firmware');
    const files = { ms2130: { name: 'open_ms2130-v0.3.0.bin', bytes: I30 }, ms2131: { name: 'open_ms2131-v0.3.0.bin', bytes: I31 } };
    const first = buildIndex({ release: { tag: 'v0.3.0', files } });
    writeOut(out, first.index, first.writes);
    assert.deepEqual(readdirSync(work), ['firmware']);
    assert.deepEqual(readdirSync(out).sort(), ['index.json', 'release']);
    assert.deepEqual(readFileSync(join(out, 'release/open_ms2131-v0.3.0.bin')), I31);
    assert.equal(parseIndex(JSON.parse(readFileSync(join(out, 'index.json'), 'utf8'))).release.label, 'v0.3.0');

    // the next release: nothing of the one before stays
    const renamed = { ms2130: { name: 'open_ms2130-v0.4.0.bin', bytes: I30 }, ms2131: { name: 'open_ms2131-v0.4.0.bin', bytes: I31 } };
    const second = buildIndex({ release: { tag: 'v0.4.0', files: renamed } });
    writeOut(out, second.index, second.writes);
    assert.deepEqual(readdirSync(work), ['firmware']);
    assert.deepEqual(readdirSync(join(out, 'release')).sort(), ['open_ms2130-v0.4.0.bin', 'open_ms2131-v0.4.0.bin']);

    // a write that fails half-way: the folder is as it was, and nothing is left next to it
    const broken = [second.writes[0], { path: 'release/x.bin', bytes: undefined }];
    assert.throws(() => writeOut(out, first.index, broken));
    assert.deepEqual(readdirSync(work), ['firmware']);
    assert.equal(JSON.parse(readFileSync(join(out, 'index.json'), 'utf8')).release.tag, 'v0.4.0');
    assert.deepEqual(readdirSync(join(out, 'release')).sort(), ['open_ms2130-v0.4.0.bin', 'open_ms2131-v0.4.0.bin']);

    // a folder the script did not make is not replaced
    const other = join(work, 'photos');
    mkdirSync(other);
    writeFileSync(join(other, 'a.jpg'), 'x');
    assert.throws(() => writeOut(other, first.index, first.writes), /not empty and has no index\.json/);
    assert.deepEqual(readdirSync(other), ['a.jpg']);
    assert.throws(() => writeOut(join(other, 'a.jpg'), first.index, first.writes), /is not a folder/);
    assert.ok(!existsSync(`${other}.new`));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

const COMMIT = '4405db5a97467f3ca9090d20b35f5b25a423e404';
const ciFiles = () => ({ 'open_ms2130.bin': I30, 'open_ms2131.bin': I31,
  SHA256SUMS: Buffer.from(`${sha256(I30)}  open_ms2130.bin\n${sha256(I31)}  open_ms2131.bin\n`) });

test('pin-main checks a CI build before it pins it', () => {
  const { index, writes } = buildPinned({ commit: COMMIT, date: '2026-12-27T02:02:28Z', files: ciFiles() });
  assert.deepEqual(index, { commit: COMMIT, date: '2026-12-27T02:02:28Z', files: {
    ms2130: { name: 'open_ms2130.bin', size: I30.length, sha256: sha256(I30) },
    ms2131: { name: 'open_ms2131.bin', size: I31.length, sha256: sha256(I31) } } });
  assert.deepEqual(writes.map((w) => w.name), ['open_ms2130.bin', 'open_ms2131.bin']);

  const without = (name) => { const f = ciFiles(); delete f[name]; return f; };
  assert.throws(() => buildPinned({ commit: COMMIT, date: 'x', files: without('SHA256SUMS') }), /SHA256SUMS is missing/);
  assert.throws(() => buildPinned({ commit: COMMIT, date: 'x', files: without('open_ms2131.bin') }), /open_ms2131\.bin is missing/);
  // the two images swapped: the checksum catches it, and so would the board check
  const swapped = { ...ciFiles(), 'open_ms2130.bin': I31, 'open_ms2131.bin': I30 };
  assert.throws(() => buildPinned({ commit: COMMIT, date: 'x', files: swapped }), /does not match SHA256SUMS/);
  const wrongBoard = { 'open_ms2130.bin': I31, 'open_ms2131.bin': I31,
    SHA256SUMS: Buffer.from(`${sha256(I31)}  open_ms2130.bin\n${sha256(I31)}  open_ms2131.bin\n`) };
  assert.throws(() => buildPinned({ commit: COMMIT, date: 'x', files: wrongBoard }), /the image is for ms2131, not for the ms2130/);

  const ok = ['--from', '/ci', '--commit', COMMIT, '--date', '2026-12-27T02:02:28Z'];
  assert.deepEqual(pinArgs(ok, '/page'), { from: '/ci', commit: COMMIT, date: '2026-12-27T02:02:28Z', out: '/page/pinned' });
  assert.throws(() => pinArgs(ok.slice(0, 4), '/page'), /^Error: usage:/);
  assert.throws(() => pinArgs([...ok, '--force', 'x'], '/page'), /^Error: usage:/);
  assert.throws(() => pinArgs(['--from', '/ci', '--commit', '4405db5', '--date', '2026-12-27T02:02:28Z'], '/page'), /full 40 hex digits/);
  assert.throws(() => pinArgs(['--from', '/ci', '--commit', COMMIT, '--date', '27 Dec'], '/page'), /--date wants/);
});

test('the pinned build is read back, checked, and offered only while it is newer than the release', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinned-test-'));
  try {
    const from = join(dir, 'ci');
    const out = join(dir, 'pinned');
    mkdirSync(from);
    for (const [name, bytes] of Object.entries(ciFiles())) writeFileSync(join(from, name), bytes);
    assert.equal(readPinned(out), null, 'no pinned/ is not an error');
    const said = console.log;
    console.log = () => {};
    try {
      pinMain(['--from', from, '--commit', COMMIT, '--date', '2026-12-27T02:02:28Z', '--out', out]);
    } finally {
      console.log = said;
    }
    assert.deepEqual(readdirSync(out).sort(), ['open_ms2130.bin', 'open_ms2131.bin', 'pinned.json']);
    const pinned = readPinned(out);
    assert.equal(pinned.commit, COMMIT);
    assert.equal(pinned.pinned, true);
    assert.deepEqual(pinned.files.ms2131, { name: 'open_ms2131.bin', bytes: I31 });

    // into the index: marked as pinned, files renamed after the commit, and the page reads it
    const { index, writes } = buildIndex({ release: { tag: 'v0.3.0', files: pinned.files }, main: pinned });
    assert.equal(index.main.pinned, true);
    assert.equal(index.main.files.ms2130.path, 'main/open_ms2130-4405db5.bin');
    assert.ok(writes.some((w) => w.path === 'main/open_ms2131-4405db5.bin'));
    assert.equal(parseIndex(JSON.parse(JSON.stringify(index))).main.pinned, true);
    // a build from CI is not marked
    const fromCi = buildIndex({ main: { commit: COMMIT, date: pinned.date, files: pinned.files } });
    assert.equal('pinned' in fromCi.index.main, false);

    // offered while the release is older, left out once a release is as new
    assert.equal(pinnedIfNewer(pinned, { tag: 'v0.3.0', published: '2026-12-20T02:13:32Z' }), pinned);
    assert.equal(pinnedIfNewer(pinned, { tag: 'v0.4.0', published: '2026-12-27T02:02:28Z' }), null);
    assert.equal(pinnedIfNewer(pinned, { tag: 'v0.4.0', published: '2027-01-02T00:00:00Z' }), null);
    assert.equal(pinnedIfNewer(pinned, { tag: 'v0.3.0', published: null }), pinned);
    assert.equal(pinnedIfNewer(null, { tag: 'v0.3.0', published: '2026-12-20T02:13:32Z' }), null);

    // a file that no longer is what pinned.json says stops the build
    writeFileSync(join(out, 'open_ms2131.bin'), I30);
    assert.throws(() => readPinned(out), /pinned\/open_ms2131\.bin: sha256 .* does not match pinned\.json/);
    writeFileSync(join(out, 'open_ms2131.bin'), I31);
    const json = JSON.parse(readFileSync(join(out, 'pinned.json'), 'utf8'));
    writeFileSync(join(out, 'pinned.json'), JSON.stringify({ ...json, commit: '4405db5' }));
    assert.throws(() => readPinned(out), /no full commit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the pinned build in the repository is intact', () => {
  const pinned = readPinned(join(import.meta.dirname, '..', 'pinned'));
  assert.ok(pinned, 'pinned/ is there');
  assert.match(pinned.commit, /^[0-9a-f]{40}$/);
});

test('a release carries its date, for the comparison with the pinned build', () => {
  assert.equal(pickReleaseAssets(release()).published, null);
  assert.equal(pickReleaseAssets({ ...release(), published_at: '2026-12-20T02:13:32Z' }).published, '2026-12-20T02:13:32Z');
  assert.equal(pickReleaseAssets({ ...release(), published_at: 'soon' }).published, null);
});
