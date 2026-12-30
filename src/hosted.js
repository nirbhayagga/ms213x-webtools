// SPDX-License-Identifier: MIT
//
// Firmware that is served next to the page: "Latest release" and "Latest main build" of step 3.
//
// The page cannot read the release files from GitHub (their download host sends no CORS header),
// so whatever publishes the page copies them to firmware/ on the page's own origin and writes
// firmware/index.json (scripts/fetch-firmware.mjs). This module reads that index, downloads the
// image for one board and checks it:
//   - its size and SHA-256 against the index, always;
//   - for a release, and for a pinned pre-release (which is a release on GitHub too, with a
//     tag), also against the checksum GitHub lists for that release, when GitHub answers.
//     That one is independent of this page's host. When GitHub cannot be asked, or lists no
//     checksum, the image is still used, and the result says that this check was skipped.
// A file that fails a check is never handed on. What comes out goes through loadImage() and the
// board check in src/app.js, like a file from the disk.
//
// These are the only network requests the page makes: firmware/index.json, files under
// firmware/, and LINKS.releaseApi. Nothing is ever sent.
//
// firmware/index.json (either section may be missing):
//   { "generated": "2026-12-25T06:00:00Z",
//     "release": { "tag": "v0.3.0", "files": {
//        "ms2130": { "name": "open_ms2130-v0.3.0.bin", "path": "release/open_ms2130-v0.3.0.bin",
//                    "size": 61040, "sha256": "<64 hex digits>" },
//        "ms2131": { ... } } },
//     "main": { "commit": "<40 hex digits>", "date": "2026-12-25T05:12:00Z", "files": { ... } } }
// "main" with "pinned": true is a build of main chosen by hand after it ran on real cards, not
// the newest one; the page then calls it "Tested main build". With "tag": "v0.4.0-pre.1" as well
// it is that pre-release, and the page calls it "Tested pre-release".
// "path" is relative to firmware/. "name" is the file's name in the release.

import { LINKS } from './links.js';

export const FIRMWARE_DIR = 'firmware/';
export const INDEX_URL = `${FIRMWARE_DIR}index.json`;

const BOARD_KEYS = { MS2130: 'ms2130', MS2131: 'ms2131' };
const MAX_SIZE = 0x10000;
const TAG = /^[\w.+-]{1,40}$/;
const NAME = /^[\w.+-]{1,100}$/;

/** A download that was turned down, with a sentence for the page */
export class HostedError extends Error {}

function parseFile(f) {
  if (!f || typeof f !== 'object') return null;
  const { path, size, sha256 } = f;
  if (typeof path !== 'string' || path.length > 200) return null;
  const parts = path.split('/');
  if (parts.some((p) => !NAME.test(p) || /^\.+$/.test(p))) return null;
  if (!Number.isInteger(size) || size < 0x34 || size > MAX_SIZE) return null;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  const name = typeof f.name === 'string' && NAME.test(f.name) ? f.name : parts[parts.length - 1];
  return { name, path, size, sha256 };
}

function parseFiles(files) {
  const out = {};
  for (const key of Object.values(BOARD_KEYS)) {
    const f = parseFile(files?.[key]);
    if (f) out[key] = f;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * What an index offers: { release, main }, each null when it is missing or not as described above.
 * release = { tag, label, files }, main = { commit, date, label, pinned, tag, files }; files has
 * ms2130 and ms2131 as far as they are there. label is what the page shows next to the choice.
 * main.tag is the tag of a pinned pre-release, else null.
 */
export function parseIndex(data) {
  const out = { release: null, main: null };
  if (!data || typeof data !== 'object') return out;
  const r = data.release;
  if (r && typeof r === 'object' && typeof r.tag === 'string' && TAG.test(r.tag)) {
    const files = parseFiles(r.files);
    if (files) out.release = { tag: r.tag, label: r.tag, files };
  }
  const m = data.main;
  if (m && typeof m === 'object' && typeof m.commit === 'string' && /^[0-9a-f]{7,40}$/.test(m.commit)) {
    const files = parseFiles(m.files);
    const date = typeof m.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(m.date) ? m.date.slice(0, 10) : null;
    const pinned = m.pinned === true;
    const tag = pinned && typeof m.tag === 'string' && TAG.test(m.tag) ? m.tag : null;
    const short = tag ?? m.commit.slice(0, 7);
    if (files) out.main = { commit: m.commit, date, label: date ? `${short}, ${date}` : short, pinned, tag, files };
  }
  return out;
}

/**
 * Read firmware/index.json. Never throws: without a usable index both choices are null and
 * `why` says what happened, for the log.
 */
export async function loadIndex(fetchFn = globalThis.fetch) {
  const none = (why) => ({ release: null, main: null, why });
  let r;
  try {
    r = await fetchFn(INDEX_URL, { cache: 'no-cache' });
  } catch (e) {
    return none(`${INDEX_URL} could not be read (${e.message || e})`);
  }
  if (!r.ok) return none(`there is no ${INDEX_URL} here (HTTP ${r.status})`);
  let data;
  try {
    data = await r.json();
  } catch {
    return none(`${INDEX_URL} is not JSON`);
  }
  const index = parseIndex(data);
  if (!index.release && !index.main) return none(`${INDEX_URL} lists no usable firmware`);
  return { ...index, why: null };
}

export async function sha256Hex(bytes, subtle = globalThis.crypto?.subtle) {
  if (!subtle) throw new HostedError("This browser can't check a download. Use a file from your computer instead.");
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function getJson(url, fetchFn) {
  const r = await fetchFn(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/**
 * The SHA-256 GitHub lists for one file of the release `tag`.
 * Returns { sha256, why, newer }: sha256 is null when GitHub could not be asked or lists none
 * (why says which), newer is the tag of the latest release when that is another one.
 * latest = false asks for the tag at once: GitHub's "latest" is never a pre-release, so for one
 * it would only say that an older release is "newer".
 */
export async function githubDigest(tag, name, fetchFn = globalThis.fetch, { latest = true } = {}) {
  try {
    let release = latest ? await getJson(`${LINKS.releaseApi}/latest`, fetchFn) : null;
    let newer = null;
    if (release?.tag_name !== tag) {
      if (typeof release?.tag_name === 'string' && TAG.test(release.tag_name)) newer = release.tag_name;
      release = await getJson(`${LINKS.releaseApi}/tags/${encodeURIComponent(tag)}`, fetchFn);
    }
    const asset = Array.isArray(release?.assets) ? release.assets.find((a) => a?.name === name) : null;
    const m = /^sha256:([0-9a-f]{64})$/i.exec(typeof asset?.digest === 'string' ? asset.digest : '');
    if (!m) return { sha256: null, why: 'GitHub lists no checksum for this file', newer };
    return { sha256: m[1].toLowerCase(), why: null, newer };
  } catch (e) {
    return { sha256: null, why: `GitHub could not be asked (${e.message || e})`, newer: null };
  }
}

/**
 * Download and check the image of one channel ('release' | 'main') for one board ('MS2130' |
 * 'MS2131'). index is what loadIndex() returned.
 * Returns { bytes, name, version, check, notes }: check is the sentence for "File check" on the
 * page, notes are lines for the log. Throws HostedError when there is no such image, when the
 * download fails, or when a checksum does not match.
 */
export async function fetchHosted(index, channel, board, { fetchFn = globalThis.fetch, subtle } = {}) {
  const entry = index?.[channel];
  const what = channel === 'release' ? 'release' : entry?.tag ? 'pre-release' : 'main build';
  if (!entry) throw new HostedError(`This page has no ${what} to offer.`);
  const file = entry.files[BOARD_KEYS[board]];
  if (!file) throw new HostedError(`This page has no ${what} for the ${board}. Use a file from your computer instead.`);

  let bytes;
  try {
    const r = await fetchFn(FIRMWARE_DIR + file.path, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    bytes = new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    throw new HostedError(`Couldn't download ${file.name} (${e.message || e}). Try again, or use a file from your computer.`);
  }
  const sum = await sha256Hex(bytes, subtle);
  if (bytes.length !== file.size || sum !== file.sha256) {
    throw new HostedError(`The download of ${file.name} doesn't match its checksum, so it won't be used. ` +
      'Try again, or use a file from your computer.');
  }

  const notes = [];
  let check = "Passed. The checksum matches this page's list.";
  if (channel === 'release' || entry.tag) {
    const gh = await githubDigest(entry.tag, file.name, fetchFn, { latest: channel === 'release' });
    if (gh.newer) notes.push(`GitHub's latest release is ${gh.newer}; this page still has ${entry.tag}.`);
    if (gh.sha256 && gh.sha256 !== sum) {
      throw new HostedError(`${file.name} on this page isn't the file GitHub has for ${entry.tag}, so it won't be used. ` +
        'Get the file from the releases page instead.');
    }
    if (gh.sha256) {
      check = `Passed. The checksum matches the ${what} on GitHub.`;
    } else {
      check = "Passed. The checksum matches this page's list. The second check against GitHub was skipped.";
      notes.push(`The check against GitHub was skipped: ${gh.why}.`);
    }
  }
  return { bytes, name: file.name, version: entry.label, check, notes };
}
