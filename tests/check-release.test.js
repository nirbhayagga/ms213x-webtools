// SPDX-License-Identifier: MIT
// The parts of scripts/check-release.mjs that need no network: what it reads from the two
// answers and when it asks for a build. Also what the workflow that runs it may and may not do.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { upstreamTag, siteTag, decide, checkHook, SITE_INDEX, HOOK_PREFIX } from '../scripts/check-release.mjs';
import { buildIndex } from '../scripts/fetch-firmware.mjs';
import { ROOT } from '../scripts/collect-site.mjs';

test('the release tag comes from tag_name, and a missing or odd one is an error', () => {
  assert.equal(upstreamTag({ tag_name: 'v0.3.0' }), 'v0.3.0');
  for (const bad of [null, {}, { tag_name: '' }, { tag_name: 7 }, { tag_name: 'v1 && rm' }, { tag_name: 'x'.repeat(65) }]) {
    assert.throws(() => upstreamTag(bad), /no release tag/);
  }
});

test("the site's tag is read from the list fetch-firmware writes", () => {
  const index = buildIndex({ release: { tag: 'v0.3.0', files: {} } }).index;
  assert.equal(siteTag(index), 'v0.3.0');
  assert.equal(siteTag({ release: null }), null);
  assert.equal(siteTag({}), null);
  assert.throws(() => siteTag(null), /not an object/);
  assert.throws(() => siteTag('v0.3.0'), /not an object/);
  assert.throws(() => siteTag({ release: {} }), /no usable release tag/);
  assert.throws(() => siteTag({ release: { tag: '<b>' } }), /no usable release tag/);
});

test('a build is asked for only when the tags differ', () => {
  assert.deepEqual(decide('v0.3.0', 'v0.3.0'), { rebuild: false, reason: 'the site already offers v0.3.0' });
  assert.equal(decide('v0.4.0', 'v0.3.0').rebuild, true);
  assert.match(decide('v0.4.0', 'v0.3.0').reason, /v0\.4\.0.*v0\.3\.0/);
  assert.equal(decide('v0.3.0', 'v0.4.0').rebuild, true, 'a release taken back leaves the site too');
  assert.match(decide('v0.3.0', null).reason, /offers none/);
});

test('only a Cloudflare Pages deploy hook is accepted, and a refused one is not shown', () => {
  assert.equal(checkHook(''), null);
  assert.equal(checkHook(HOOK_PREFIX + 'abc-123'), HOOK_PREFIX + 'abc-123');
  for (const bad of ['https://example.com/hook', 'http://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/x', HOOK_PREFIX + 'a b']) {
    assert.throws(() => checkHook(bad), (e) => /not a Cloudflare Pages deploy hook/.test(e.message) && !e.message.includes(bad));
  }
});

test('the site address is the published one', () => {
  assert.equal(SITE_INDEX, 'https://ms213x-webtools.pages.dev/firmware/index.json');
});

test('the workflow runs on a schedule or by hand only, on main, with read access', () => {
  const yml = readFileSync(join(ROOT, '.github/workflows/release-check.yml'), 'utf8');
  const on = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:'));
  assert.match(on, /schedule:\s*\n\s*- cron: '\d+ \d+ \* \* \*'/, 'once a day');
  assert.match(on, /workflow_dispatch:/);
  assert.doesNotMatch(on, /push|pull_request/, 'nothing a fork or a pull request can start');
  assert.match(yml, /\npermissions:\n  contents: read\n/);
  assert.match(yml, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(yml, /persist-credentials: false/);
  assert.match(yml, /run: node scripts\/check-release\.mjs\n/);
  // the hook reaches the one step that uses it, as an environment variable, never a command line
  assert.equal(yml.split('secrets.CLOUDFLARE_DEPLOY_HOOK').length, 2);
  assert.match(yml, /env:\n\s+CLOUDFLARE_DEPLOY_HOOK: \$\{\{ secrets\.CLOUDFLARE_DEPLOY_HOOK \}\}/);
  assert.doesNotMatch(yml, /CLOUDFLARE_API_TOKEN|wrangler/);
});
