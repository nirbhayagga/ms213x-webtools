// SPDX-License-Identifier: MIT
// The parts of scripts/check-release.mjs that need no network: what it reads from the two
// answers and when it asks for a build.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { upstreamTag, siteTag, decide, checkHook, SITE_INDEX, HOOK_PREFIX } from '../scripts/check-release.mjs';
import { buildIndex } from '../scripts/fetch-firmware.mjs';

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
