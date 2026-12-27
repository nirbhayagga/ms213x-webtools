#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Copies what is published into site/: the folder the deploy workflow hands to Cloudflare Pages.
// SITE_FILES below is the whole list. A file that is not in it is not published, and
// tests/site.test.js fails when a page refers to one that is missing from it.
//
//   node scripts/collect-site.mjs [--out DIR] [--no-firmware]
//
// firmware/ is made by scripts/fetch-firmware.mjs and has to be there, as for the deploy.
// --no-firmware leaves it out, to look at the rest without downloading anything; the page then
// offers "A file on this computer" only. The output folder must not exist yet or be empty.

import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Files and folders of the repository that make up the site, under the same names */
export const SITE_FILES = Object.freeze([
  'index.html', '404.html', 'style.css', 'src',
  'favicon.svg', 'favicon.ico', 'og.png',
  'robots.txt', '_headers', 'LICENSE',
]);
/** Made by scripts/fetch-firmware.mjs, not in the repository */
export const FIRMWARE = 'firmware';

/** Copy the site from `root` to `out`. Returns the names that were copied. */
export function collectSite({ root = ROOT, out = join(root, 'site'), firmware = true } = {}) {
  const names = firmware ? [...SITE_FILES, FIRMWARE] : [...SITE_FILES];
  for (const name of names) {
    if (!existsSync(join(root, name))) {
      throw new Error(name === FIRMWARE ? 'firmware/ is missing: run scripts/fetch-firmware.mjs first, or pass --no-firmware'
        : `${name} is missing`);
    }
  }
  if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`);
  mkdirSync(out, { recursive: true });
  for (const name of names) cpSync(join(root, name), join(out, name), { recursive: true });
  return names;
}

export function parseArgs(argv, root = ROOT) {
  const opts = { root, out: join(root, 'site'), firmware: true };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-firmware') opts.firmware = false;
    else if (argv[i] === '--out' && argv[i + 1]) opts.out = resolve(argv[++i]);
    else throw new Error('usage: node scripts/collect-site.mjs [--out DIR] [--no-firmware]');
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const names = collectSite(opts);
    console.log(`Collected ${names.join(', ')} into ${opts.out}`);
  } catch (e) {
    console.error(`collect-site: ${e.message}`);
    process.exit(1);
  }
}
