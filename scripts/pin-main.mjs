#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Pins one build of open-ms213x's main branch, or one of its pre-releases: the page then offers
// it as "Tested main build" or "Tested pre-release" next to the latest release
// (scripts/fetch-firmware.mjs reads pinned/). Run by hand, after the build has run on real cards;
// the result is committed.
//
// A build of main:
//   gh run download RUN -R columna1/open-ms213x -n open-ms2130-firmware -D DIR
//   node scripts/pin-main.mjs --from DIR --commit SHA --date 2026-12-27T02:02:28Z
// DIR holds what open-ms213x's CI publishes for a run on main: open_ms2130.bin, open_ms2131.bin
// and SHA256SUMS.
//
// A pre-release:
//   gh release download v0.4.0-pre.1 -R columna1/open-ms213x -D DIR
//   node scripts/pin-main.mjs --from DIR --tag v0.4.0-pre.1 --commit SHA --date 2026-12-28T18:28:22Z
// DIR holds the files of that release: open_ms2130-v0.4.0-pre.1.bin, open_ms2131-v0.4.0-pre.1.bin
// and SHA256SUMS. Its other files are not looked at. SHA is the commit the tag points to.
//
// Each image is checked against SHA256SUMS and with the page's own image checks (a valid image,
// and for the board its name says). Any failure leaves pinned/ as it was.
// Node 20 or later, no packages, no network.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BOARDS, checkImage, parseSha256Sums, pinnedName, sha256 } from './fetch-firmware.mjs';

export const PINNED = 'pinned';
export const PINNED_INDEX = 'pinned.json';

const USAGE = 'usage: node scripts/pin-main.mjs --from DIR [--tag TAG] --commit SHA --date ISO-DATE [--out DIR]';

/** { from, commit, date, out } from the arguments, with tag when --tag is given. Throws the usage line for anything else. */
export function pinArgs(argv, root) {
  const a = { from: null, commit: null, date: null, out: join(root, PINNED) };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!['--from', '--tag', '--commit', '--date', '--out'].includes(key) || !value || value.startsWith('--')) throw new Error(USAGE);
    a[key.slice(2)] = key === '--from' || key === '--out' ? resolve(value) : value;
  }
  if (!a.from || !a.commit || !a.date) throw new Error(USAGE);
  if ('tag' in a && !/^[\w.+-]{1,40}$/.test(a.tag)) throw new Error('--tag wants the tag of the pre-release, as in v0.4.0-pre.1');
  if (!/^[0-9a-f]{40}$/.test(a.commit)) throw new Error('--commit wants the full 40 hex digits of the commit');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(a.date) || Number.isNaN(Date.parse(a.date))) {
    throw new Error('--date wants the commit\'s time as 2026-12-27T02:02:28Z');
  }
  return a;
}

/**
 * What to write for the files of one CI run, or with a tag of that pre-release:
 * { index, writes: [{ name, bytes }] }.
 * files = { 'open_ms2130.bin': bytes, 'open_ms2131.bin': bytes, SHA256SUMS: bytes }; with a tag
 * the images are named as in the release, 'open_ms2130-<tag>.bin', and keep that name.
 */
export function buildPinned({ commit, date, tag = null, files }) {
  if (!files.SHA256SUMS) throw new Error('SHA256SUMS is missing');
  const sums = parseSha256Sums(Buffer.from(files.SHA256SUMS).toString('utf8'));
  const index = tag ? { tag, commit, date, files: {} } : { commit, date, files: {} };
  const writes = [];
  for (const board of BOARDS) {
    const name = pinnedName(board, tag);
    const bytes = files[name];
    if (!bytes) throw new Error(`${name} is missing`);
    checkImage(bytes, name, board, { sha256: { SHA256SUMS: sums[name] } });
    index.files[board] = { name, size: bytes.length, sha256: sha256(bytes) };
    writes.push({ name, bytes });
  }
  return { index, writes };
}

export function main(argv) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const a = pinArgs(argv, root);
  const files = {};
  const tag = a.tag ?? null;
  for (const name of [...BOARDS.map((b) => pinnedName(b, tag)), 'SHA256SUMS']) {
    const path = join(a.from, name);
    if (existsSync(path)) files[name] = readFileSync(path);
  }
  const { index, writes } = buildPinned({ commit: a.commit, date: a.date, tag, files });
  // The new folder is made next to the old one and swapped in, so a failure leaves the old one
  const fresh = `${a.out}.new`;
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh, { recursive: true });
  for (const w of writes) writeFileSync(join(fresh, w.name), w.bytes);
  writeFileSync(join(fresh, PINNED_INDEX), `${JSON.stringify(index, null, 2)}\n`);
  rmSync(a.out, { recursive: true, force: true });
  renameSync(fresh, a.out);
  console.log(`pinned ${tag ? `pre-release ${tag}, ` : 'main '}${a.commit.slice(0, 7)} (${a.date}) in ${a.out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`pin-main: ${e.message || e}`);
    process.exit(1);
  }
}
