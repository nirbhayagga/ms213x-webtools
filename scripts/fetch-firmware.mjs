#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Puts the firmware the page offers into firmware/, next to the page, and writes
// firmware/index.json (the format is described in src/hosted.js). Run by `npm run build`;
// Node 20 or later, no packages.
//
//   node scripts/fetch-firmware.mjs [--out DIR]
//
// Latest release: the two board images of the newest open-ms213x release. Each is checked
// against the checksum the GitHub API lists for it, against the release's SHA256SUMS, and with
// the page's own image checks (a valid image, and for the board its name says). Any failure
// ends the script with an error and leaves firmware/ as it was.
//
// Latest main build: only with GITHUB_TOKEN set, because GitHub wants a login for artifacts. The
// artifact "open-ms2130-firmware" of the newest successful CI run on main; its zip holds
// open_ms2130.bin, open_ms2131.bin and SHA256SUMS (the "Collect the firmware" step of
// open-ms213x's .github/workflows/ci.yml). `unzip` is needed. If this part fails, the script
// says why and goes on without a main build.
//
// Tested main build: without a main build from CI, the build in pinned/ (scripts/pin-main.mjs),
// which is in the repository. It is a build of main or, with "tag" in pinned.json, a pre-release
// ("Tested pre-release"). It is left out once the latest release is as new as it. A pinned/
// that does not match its own pinned.json ends the script with an error.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadImage } from '../src/image.js';
import { boardByPid } from '../src/protocol.js';

export const REPO = 'columna1/open-ms213x';
export const API = `https://api.github.com/repos/${REPO}`;
export const ARTIFACT = 'open-ms2130-firmware';
export const WORKFLOW = 'ci.yml';
export const BOARDS = ['ms2130', 'ms2131'];

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** SHA256SUMS as sha256sum writes it: { 'file name': 'hex', ... } */
export function parseSha256Sums(text) {
  const sums = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})[ \t]+\*?(.+)$/.exec(line.trim());
    if (m) sums[m[2].trim().replace(/^\.\//, '')] = m[1].toLowerCase();
  }
  return sums;
}

function digestOf(asset) {
  const m = /^sha256:([0-9a-f]{64})$/i.exec(asset?.digest ?? '');
  return m ? m[1].toLowerCase() : null;
}

/**
 * What to download from a release (the JSON of /releases/latest):
 * { tag, sums: { url }, files: { ms2130: { name, size, sha256, url }, ms2131: { ... } } }.
 * Throws when a board image, its checksum or SHA256SUMS is not there.
 */
export function pickReleaseAssets(release) {
  const tag = release?.tag_name;
  if (typeof tag !== 'string' || !/^[\w.+-]{1,40}$/.test(tag)) throw new Error('the release has no usable tag name');
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const base = `https://github.com/${REPO}/releases/download/`;
  const urlOf = (a) => {
    if (typeof a.browser_download_url !== 'string' || !a.browser_download_url.startsWith(base)) {
      throw new Error(`${a.name}: unexpected download address`);
    }
    return a.browser_download_url;
  };
  const files = {};
  for (const board of BOARDS) {
    const found = assets.filter((a) => new RegExp(`^open_${board}-[\\w.+-]+\\.bin$`).test(a?.name ?? ''));
    if (found.length !== 1) throw new Error(`release ${tag}: expected one open_${board}-*.bin, found ${found.length}`);
    const [a] = found;
    const digest = digestOf(a);
    if (!digest) throw new Error(`release ${tag}: GitHub lists no sha256 for ${a.name}`);
    if (!Number.isInteger(a.size)) throw new Error(`release ${tag}: GitHub lists no size for ${a.name}`);
    files[board] = { name: a.name, size: a.size, sha256: digest, url: urlOf(a) };
  }
  const sums = assets.find((a) => a?.name === 'SHA256SUMS');
  if (!sums) throw new Error(`release ${tag}: no SHA256SUMS`);
  const published = typeof release.published_at === 'string' && !Number.isNaN(Date.parse(release.published_at)) ? release.published_at : null;
  return { tag, published, sums: { url: urlOf(sums) }, files };
}

/** The sum SHA256SUMS has for a board's image: under the file's own name, else its only open_<board>*.bin line */
export function sumFor(sums, name, board) {
  if (sums[name]) return sums[name];
  const others = Object.keys(sums).filter((n) => new RegExp(`^open_${board}\\b.*\\.bin$`).test(n));
  return others.length === 1 ? sums[others[0]] : null;
}

/**
 * Check one downloaded image: size and sha256 as expected (expected = { size?, sha256: [..] },
 * every listed sum must match), a valid firmware image, and for this board. Returns its sha256.
 */
export function checkImage(bytes, name, board, expected) {
  if (expected.size !== undefined && bytes.length !== expected.size) {
    throw new Error(`${name}: ${bytes.length} bytes, expected ${expected.size}`);
  }
  const sum = sha256(bytes);
  for (const [who, want] of Object.entries(expected.sha256)) {
    if (!want) throw new Error(`${name}: ${who} has no checksum for it`);
    if (want !== sum) throw new Error(`${name}: sha256 ${sum} does not match ${who} (${want})`);
  }
  const image = loadImage(new Uint8Array(bytes), name); // throws when it is not an image
  const is = boardByPid(image.pid)?.name.toLowerCase() ?? null;
  if (is !== board) throw new Error(`${name}: the image is for ${is ?? 'an unknown board'}, not for the ${board}`);
  return sum;
}

/** The newest run that has what is wanted: the list of /actions/workflows/ci.yml/runs */
export function pickRun(runs) {
  const list = Array.isArray(runs?.workflow_runs) ? runs.workflow_runs : [];
  return list.find((r) => r?.head_branch === 'main' && r.event === 'push' && r.conclusion === 'success' &&
    /^[0-9a-f]{40}$/.test(r.head_sha ?? '')) ?? null;
}

/** The firmware artifact of a run: the list of /actions/runs/<id>/artifacts */
export function pickArtifact(artifacts) {
  const list = Array.isArray(artifacts?.artifacts) ? artifacts.artifacts : [];
  return list.find((a) => a?.name === ARTIFACT && !a.expired && typeof a.archive_download_url === 'string' &&
    a.archive_download_url.startsWith(`${API}/actions/artifacts/`)) ?? null;
}

/** An image's name in pinned/: as CI names it, or with a tag as that pre-release names it */
export const pinnedName = (board, tag = null) => (tag ? `open_${board}-${tag}.bin` : `open_${board}.bin`);

/**
 * The pinned build in `dir` (pinned/, written by scripts/pin-main.mjs): { commit, date, files }
 * with files as buildIndex() wants them, or null when there is none. A pinned pre-release also
 * has its tag. Every image has to match pinned.json and pass the page's image checks; anything
 * else throws.
 */
export function readPinned(dir) {
  const path = join(dir, 'pinned.json');
  if (!existsSync(path)) return null;
  const p = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof p?.commit !== 'string' || !/^[0-9a-f]{40}$/.test(p.commit)) throw new Error('pinned.json: no full commit');
  if (typeof p.date !== 'string' || Number.isNaN(Date.parse(p.date))) throw new Error('pinned.json: no usable date');
  const tagged = p.tag !== undefined;
  if (tagged && (typeof p.tag !== 'string' || !/^[\w.+-]{1,40}$/.test(p.tag))) throw new Error('pinned.json: no usable tag');
  const files = {};
  for (const board of BOARDS) {
    const f = p.files?.[board];
    if (!f || f.name !== pinnedName(board, tagged ? p.tag : null) || !Number.isInteger(f.size)) throw new Error(`pinned.json: no entry for the ${board}`);
    const bytes = readFileSync(join(dir, f.name));
    checkImage(bytes, `pinned/${f.name}`, board, { size: f.size, sha256: { 'pinned.json': f.sha256 } });
    files[board] = { name: f.name, bytes };
  }
  return { commit: p.commit, date: p.date, pinned: true, ...(tagged ? { tag: p.tag } : {}), files };
}

/**
 * Whether the pinned build is still worth offering: only while it is newer than the latest
 * release. Without the release's date it is offered. Returns the build or null.
 */
export function pinnedIfNewer(pinned, release) {
  if (!pinned) return null;
  if (release?.published && Date.parse(release.published) >= Date.parse(pinned.date)) return null;
  return pinned;
}

/**
 * firmware/index.json from what was fetched. release = { tag, files }, main = { commit, date,
 * files, pinned?, tag? } or null (pinned: a build chosen by hand, not the newest one; tag: that
 * build is this pre-release, and its files keep their names); files = { ms2130: { name, bytes }, ms2131: { ... } }.
 * Returns { index, writes: [{ path, bytes }] } with paths relative to firmware/.
 */
export function buildIndex({ release = null, main = null, now = new Date() }) {
  const index = { generated: now.toISOString() };
  const writes = [];
  const section = (dir, files, rename) => {
    const out = {};
    for (const board of BOARDS) {
      const f = files[board];
      if (!f) continue;
      const name = rename ? rename(board) : f.name;
      const path = `${dir}/${name}`;
      out[board] = { name, path, size: f.bytes.length, sha256: sha256(f.bytes) };
      writes.push({ path, bytes: f.bytes });
    }
    return out;
  };
  if (release) index.release = { tag: release.tag, files: section('release', release.files) };
  if (main) {
    const short = main.commit.slice(0, 7);
    const tag = main.pinned && main.tag ? main.tag : null;
    index.main = { commit: main.commit, date: main.date, files: section('main', main.files, tag ? null : (b) => `open_${b}-${short}.bin`) };
    if (main.pinned) index.main.pinned = true;
    if (tag) index.main.tag = tag;
  }
  return { index, writes };
}

/** The folder to write: `--out DIR`, else firmware/ next to the page. Anything else is a mistake. */
export function outDir(argv, root) {
  if (argv.length === 0) return join(root, 'firmware');
  if (argv.length === 2 && argv[0] === '--out' && argv[1] && !argv[1].startsWith('--')) return resolve(argv[1]);
  throw new Error('usage: node scripts/fetch-firmware.mjs [--out DIR]');
}

/**
 * Put the files and index.json in `out`, replacing what was there as a whole. The new folder is
 * made next to it (`out`.new) and swapped in with a rename, so `out` is either the old one or the
 * new one, also when this fails half-way. `out` has to be a folder this script made, or a new one.
 */
export function writeOut(out, index, writes) {
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) throw new Error(`${out} is not a folder`);
    if (readdirSync(out).length && !existsSync(join(out, 'index.json'))) {
      throw new Error(`${out} is not empty and has no index.json: not replacing it`);
    }
  }
  const fresh = `${out}.new`;
  const old = `${out}.old`;
  rmSync(fresh, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
  try {
    mkdirSync(fresh, { recursive: true });
    for (const w of writes) {
      mkdirSync(dirname(join(fresh, w.path)), { recursive: true });
      writeFileSync(join(fresh, w.path), w.bytes);
    }
    writeFileSync(join(fresh, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
    const had = existsSync(out);
    if (had) renameSync(out, old);
    try {
      renameSync(fresh, out);
    } catch (e) {
      if (had) renameSync(old, out);
      throw e;
    }
  } finally {
    rmSync(fresh, { recursive: true, force: true });
    rmSync(old, { recursive: true, force: true });
  }
}

// ---- everything below talks to the network ----

async function get(url, token) {
  const headers = { 'User-Agent': 'ms213x-webtools', Accept: 'application/vnd.github+json' };
  if (token && url.startsWith('https://api.github.com/')) headers.Authorization = `Bearer ${token}`;
  // A download that hangs ends here, not with the job's time limit
  const r = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
}

const getJson = async (url, token) => (await get(url, token)).json();
const getBytes = async (url, token) => Buffer.from(await (await get(url, token)).arrayBuffer());

async function fetchRelease(token) {
  const picked = pickReleaseAssets(await getJson(`${API}/releases/latest`, token));
  const sums = parseSha256Sums((await getBytes(picked.sums.url)).toString('utf8'));
  const files = {};
  for (const board of BOARDS) {
    const f = picked.files[board];
    const bytes = await getBytes(f.url);
    checkImage(bytes, f.name, board, { size: f.size, sha256: { 'the GitHub API': f.sha256, SHA256SUMS: sumFor(sums, f.name, board) } });
    files[board] = { name: f.name, bytes };
    console.log(`release ${picked.tag}: ${f.name}, ${bytes.length} bytes, checked`);
  }
  return { tag: picked.tag, published: picked.published, files };
}

async function fetchMain(token, work) {
  const run = pickRun(await getJson(`${API}/actions/workflows/${WORKFLOW}/runs?branch=main&event=push&status=success&per_page=10`, token));
  if (!run) throw new Error('no successful CI run on main');
  const artifact = pickArtifact(await getJson(`${API}/actions/runs/${run.id}/artifacts?per_page=100`, token));
  if (!artifact) throw new Error(`run ${run.id} has no artifact ${ARTIFACT} (it may have expired)`);
  const zip = await getBytes(artifact.archive_download_url, token);
  const zipSum = digestOf(artifact);
  if (zipSum && zipSum !== sha256(zip)) throw new Error('the artifact zip does not match the checksum GitHub lists for it');
  const dir = join(work, 'artifact');
  mkdirSync(dir);
  writeFileSync(join(work, 'artifact.zip'), zip);
  // -j: no directories from the zip, and only these three names
  execFileSync('unzip', ['-q', '-j', '-o', join(work, 'artifact.zip'), 'open_ms2130.bin', 'open_ms2131.bin', 'SHA256SUMS', '-d', dir]);
  const sums = parseSha256Sums(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'));
  const files = {};
  for (const board of BOARDS) {
    const name = `open_${board}.bin`;
    const bytes = readFileSync(join(dir, name));
    checkImage(bytes, name, board, { sha256: { SHA256SUMS: sums[name] } });
    files[board] = { name, bytes };
    console.log(`main ${run.head_sha.slice(0, 7)}: ${name}, ${bytes.length} bytes, checked`);
  }
  return { commit: run.head_sha, date: run.head_commit?.timestamp ?? run.created_at ?? null, files };
}

export async function main(argv) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const out = outDir(argv, root);
  // Asked before anything is downloaded; writeOut() asks again
  if (existsSync(out) && statSync(out).isDirectory() && readdirSync(out).length && !existsSync(join(out, 'index.json'))) {
    throw new Error(`${out} is not empty and has no index.json: not replacing it`);
  }
  const token = process.env.GITHUB_TOKEN || null;
  const work = mkdtempSync(join(tmpdir(), 'fetch-firmware-'));
  try {
    const release = await fetchRelease(token);
    let fromMain = null;
    if (!token) {
      console.log('main build: skipped, GITHUB_TOKEN is not set');
    } else {
      try {
        fromMain = await fetchMain(token, work);
      } catch (e) {
        console.warn(`main build: left out: ${e.message || e}`);
      }
    }
    if (!fromMain) {
      const pinned = readPinned(join(root, 'pinned'));
      fromMain = pinnedIfNewer(pinned, release);
      const what = pinned?.tag ? 'tested pre-release' : 'tested main build';
      const which = pinned?.tag ? `${pinned.tag} (${pinned.commit.slice(0, 7)})` : pinned?.commit.slice(0, 7);
      if (pinned) console.log(fromMain ? `${what}: pinned ${which}` : `${what}: left out, release ${release.tag} is as new as the pinned ${which}`);
    }
    const { index, writes } = buildIndex({ release, main: fromMain });
    writeOut(out, index, writes);
    console.log(`wrote ${out}: release ${index.release.tag}${index.main ? `, ${index.main.tag ? `pre-release ${index.main.tag}` : `main ${index.main.commit.slice(0, 7)}`}${index.main.pinned ? ' (pinned)' : ''}` : ''}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`fetch-firmware: ${e.message || e}`);
    process.exit(1);
  });
}
