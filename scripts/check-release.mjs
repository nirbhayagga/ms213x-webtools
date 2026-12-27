#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Asks whether the published site still offers the newest open-ms2130 release, and if not,
// asks Cloudflare Pages to build the site again. Run once a day by
// .github/workflows/release-check.yml; Node 20 or later, no packages.
//
//   node scripts/check-release.mjs [--dry-run]
//
// Compares two public facts: the tag of the newest release (GitHub's API) and the tag in the
// site's own firmware/index.json. Only when they differ is the deploy hook called, an address
// in CLOUDFLARE_DEPLOY_HOOK that can do one thing: start a build of this site. The build then
// runs the usual checks on the new release (scripts/fetch-firmware.mjs), and a build that fails
// leaves the site as it was.
//
// Without the hook the script says what it would have done and ends well, so the job is
// harmless in a fork. If either fact cannot be read it ends with an error and builds nothing.
// The hook's address is never printed.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { API } from './fetch-firmware.mjs';

export const SITE_INDEX = 'https://ms213x-webtools.pages.dev/firmware/index.json';
export const HOOK_PREFIX = 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/';

const isTag = (t) => typeof t === 'string' && /^[\w.+-]{1,64}$/.test(t);

// The release's tag from GitHub's answer to /releases/latest
export function upstreamTag(release) {
  if (!release || !isTag(release.tag_name)) throw new Error('GitHub named no release tag');
  return release.tag_name;
}

// The tag the site offers, or null when its list holds no release
export function siteTag(index) {
  if (!index || typeof index !== 'object') throw new Error("the site's firmware list is not an object");
  if (index.release == null) return null;
  if (!isTag(index.release.tag)) throw new Error("the site's firmware list has no usable release tag");
  return index.release.tag;
}

// Different tags mean a build, in either direction: a release taken back upstream should
// leave the site too.
export function decide(upstream, site) {
  if (upstream === site) return { rebuild: false, reason: `the site already offers ${site}` };
  return { rebuild: true, reason: `the newest release is ${upstream}, the site offers ${site ?? 'none'}` };
}

// A hook is used only if it is a Cloudflare Pages deploy hook; anything else is refused
// without being shown.
export function checkHook(hook) {
  if (!hook) return null;
  if (!hook.startsWith(HOOK_PREFIX) || /\s/.test(hook)) throw new Error('CLOUDFLARE_DEPLOY_HOOK is not a Cloudflare Pages deploy hook');
  return hook;
}

// ---- everything below talks to the network ----

async function getJson(url, token) {
  const headers = { 'User-Agent': 'ms213x-webtools', Accept: 'application/json' };
  if (token && url.startsWith('https://api.github.com/')) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

export async function main(argv, env = process.env) {
  const dry = argv.includes('--dry-run');
  const hook = checkHook(env.CLOUDFLARE_DEPLOY_HOOK || '');
  const upstream = upstreamTag(await getJson(`${API}/releases/latest`, env.GITHUB_TOKEN || null));
  const site = siteTag(await getJson(SITE_INDEX, null));
  const { rebuild, reason } = decide(upstream, site);
  console.log(reason);
  if (!rebuild) return;
  if (dry) return console.log('dry run: no build asked for');
  if (!hook) return console.log('CLOUDFLARE_DEPLOY_HOOK is not set: no build asked for');
  let status;
  try {
    status = (await fetch(hook, { method: 'POST', signal: AbortSignal.timeout(30_000) })).status;
  } catch {
    throw new Error('the deploy hook could not be reached'); // the error's own text may hold the address
  }
  if (status < 200 || status > 299) throw new Error(`the deploy hook answered HTTP ${status}`);
  console.log('asked Cloudflare Pages for a new build');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`check-release: ${e.message || e}`);
    process.exit(1);
  });
}
