// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkUpdate } from '../../skills/arsi/scripts/check-update.mjs';

async function cache(t) {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function release(tag, overrides) {
  return Response.json({
    tag_name: tag,
    draft: false,
    prerelease: false,
    body: '## Changes\r\n\r\n- **Added a new [starter](https://example.org).**\r\n- Another change',
    ...overrides,
  });
}

test('the Skill compares stable releases numerically and reuses the public metadata for 24 hours', async (t) => {
  const cacheDir = await cache(t);
  let calls = 0;
  const fetchRelease = async (url, options) => {
    calls++;
    assert.equal(
      url,
      'https://api.github.com/repos/ARSI-LAB/ARSI/releases/latest',
    );
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    return release(calls === 1 ? '0.0.10' : 'v0.1.0');
  };
  const check = (baseline, now) =>
    checkUpdate({ cacheDir, fetchRelease, baseline, now });
  const day = 86_400_000;
  const notice = await check('0.0.9', 0);
  assert.deepEqual(notice, {
    updateAvailable: true,
    baseline: '0.0.9',
    latest: '0.0.10',
    url: 'https://github.com/ARSI-LAB/ARSI/releases/tag/0.0.10',
    summary: 'Added a new starter.',
  });
  assert.deepEqual(await check('0.0.9', day - 1), notice);
  assert.deepEqual(await check('0.0.10', day - 1), { updateAvailable: false });
  assert.deepEqual(await check('0.1.0', day - 1), { updateAvailable: false });
  assert.equal(calls, 1);
  const refreshed = await check('0.0.10', day);
  assert.equal(refreshed.latest, '0.1.0');
  assert.equal(
    refreshed.url,
    'https://github.com/ARSI-LAB/ARSI/releases/tag/v0.1.0',
  );
  assert.equal(calls, 2);
});

test('failed checks and non-release data do not announce or cache an update', async (t) => {
  const cacheDir = await cache(t);
  for (const fetchRelease of [
    async () => {
      throw new DOMException('Timed out', 'TimeoutError');
    },
    async () => new Response(null, { status: 403 }),
    async () => new Response('bad JSON'),
    async () => release('1.0.0', { draft: true }),
    async () => release('1.0.0', { prerelease: true }),
    async () => release('1.0.0-rc.1'),
    async () => release('../other'),
  ]) {
    assert.deepEqual(await checkUpdate({ cacheDir, fetchRelease }), {
      status: 'unavailable',
    });
  }
  const result = await checkUpdate({
    cacheDir,
    baseline: '0.0.1',
    fetchRelease: async () => release('1.0.0'),
  });
  assert.equal(result.latest, '1.0.0');
});

test('invalid or unwritable caches leave the check usable and cannot redirect notices', async (t) => {
  const dir = await cache(t);
  const file = join(dir, 'update-check.json');
  await writeFile(
    file,
    JSON.stringify({ checkedAt: 1, tag: '2.0.0/other', summary: '' }),
  );
  for (const cacheDir of [dir, file]) {
    const notice = await checkUpdate({
      cacheDir,
      baseline: '0.0.1',
      now: 2,
      fetchRelease: async () =>
        release('1.0.0', { body: null, html_url: 'https://example.org' }),
    });
    assert.equal(
      notice.url,
      'https://github.com/ARSI-LAB/ARSI/releases/tag/1.0.0',
    );
    assert.equal(notice.summary, '');
  }
});
