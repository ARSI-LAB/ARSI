// Copyright 2026 Huawei Technologies Co., Ltd.
//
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
import { test } from 'node:test';
import { validateFields } from '../../src/plugins/application-harness/field-validation.js';
import {
  dshFields,
  dshSnapshot,
  dshUpdate,
} from '../../src/plugins/application-harness/native/dsh/config.js';
import type { Change } from '../../src/plugins/application-harness/native/transaction.js';
import { parseDshFields } from '../../src/plugins/application-harness/native/format.js';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  captureNativeHome,
  inspectNativeHome,
} from '../../src/plugins/application-harness/native/inventory.js';
import {
  applyNativeHome,
  rollbackNativeHome,
} from '../../src/plugins/application-harness/native/delivery.js';

const text = [
  '- id: unselected',
  '  config: { other: local }',
  '- id: subagent',
  '  config: { maxDepth: 1 } # retain note',
  '- insert:',
  '    - id: audit-client',
  "      name: '@deepseek-ai/dsh-mcp-client'",
  '      config:',
  '        transport: streamable-http',
  '        serverName: audit',
  "        url: 'http://localhost:9000/v1' # retain quotes",
  '',
].join('\r\n');
const mcp = 'mcpServers/audit';
const depth = 'settings/maxDepth';
test('DSH grants edits to captured Cordis fields while protecting the MCP identity', async () => {
  const path = 'cordis.patch.yml';
  const fields = {
    '/0/config/maxDepth': { type: 'integer', min: 0, max: 1 },
    '/1/insert/0/config/url': {
      type: 'string',
      values: ['http://127.0.0.1:37430/v1', 'http://127.0.0.1:37430/v2'],
    },
  };
  const profile = await readFile(
    new URL('../fixtures/harness/dsh/cordis.patch.yml', import.meta.url),
    'utf8',
  );
  const before = dshSnapshot(profile, [depth, mcp]);
  const after = before
    .replace('maxDepth: 0', 'maxDepth: 1')
    .replace('/v1', '/v2');
  assert.match(after, /maxDepth: 1/);
  assert.match(after, /37430\/v2/);
  validateFields(path, fields, before, after);
  assert.throws(
    () =>
      validateFields(
        path,
        fields,
        before,
        after.replace('serverName: audit', 'serverName: other'),
      ),
    /Protected setting/,
  );
});

test('DSH snapshots include only selected data and retain the native form', () => {
  const selected = dshSnapshot(text, [mcp, depth]);
  assert.ok(!selected.includes('unselected'));
  assert.deepEqual(
    parseDshFields(selected, true).map((f) => f.id),
    [depth, mcp],
  );
  assert.deepEqual(parseDshFields(dshSnapshot(text, [mcp]), true)[0]?.field, [
    '0',
    'insert',
    '0',
    'config',
    'url',
  ]);
  assert.throws(() => parseDshFields(text, true), /restricted/);
  assert.throws(() => dshSnapshot(text, ['mcpServers/absent']), /Missing/);
});

test('DSH updates and restores only the scalar bytes, revalidating untrusted receipts', () => {
  const field = dshFields(text).find((f) => f.id === mcp)!;
  const change: Change = {
    path: 'cordis.patch.yml',
    id: mcp,
    field: field.field,
    before: JSON.stringify(field.value),
    after: JSON.stringify('http://localhost:9000/v2'),
  };
  const modified = dshUpdate(text, change);
  assert.equal(
    modified,
    text.replace("'http://localhost:9000/v1'", '"http://localhost:9000/v2"'),
  );
  assert.equal(
    dshUpdate(modified, {
      ...change,
      before: change.after,
      after: change.before,
    }),
    text,
  );
  assert.throws(() =>
    dshUpdate(text, {
      ...change,
      restore: '"http://localhost:9000/v2" # hidden',
    }),
  );
  assert.throws(() => dshUpdate(text, { ...change, field: ['0'] }));
  assert.throws(() => dshUpdate(text, { ...change, id: depth }));
});

test('DSH rejects executable YAML, credentials, invalid types and ambiguous values', () => {
  for (const value of ["!!js '1'", '*missing', '&depth 1', '!!int 1']) {
    assert.throws(() =>
      dshFields(text.replace('maxDepth: 1', 'maxDepth: ' + value)),
    );
  }
  for (const value of [
    'http://user@host/mcp',
    'http://host/?secret',
    'file:///tmp',
  ]) {
    assert.deepEqual(
      dshFields(text.replace('http://localhost:9000/v1', value)).map(
        (f) => f.id,
      ),
      [depth],
    );
  }
  assert.deepEqual(
    dshFields(text + '        headers: { secret: x }').map((f) => f.id),
    [depth],
  );
  assert.deepEqual(
    dshFields(
      text + '- id: audit-client\n  config: { headers: { secret: x } }',
    ).map((f) => f.id),
    [depth],
  );
  assert.throws(() => dshFields(text + text));
  assert.throws(() =>
    dshSnapshot(text.replace('maxDepth: 1', 'maxDepth: -1'), [depth]),
  );
});

test('DSH profile applies both fields by identity even when capture omits earlier rows', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-profile-')));
  const target = { solver: 'dsh', home: join(root, 'profile') };
  const original = join(target.home, 'cordis.patch.yml');
  const baseline = join(root, 'baseline');
  const candidate = join(root, 'candidate');
  try {
    await mkdir(target.home);
    await writeFile(original, text);
    assert.deepEqual((await inspectNativeHome(target)).resources, [mcp, depth]);
    await captureNativeHome(target, [mcp, depth], baseline);
    await cp(baseline, candidate, { recursive: true });
    const path = join(candidate, 'cordis.patch.yml');
    await writeFile(
      path,
      (await readFile(path, 'utf8'))
        .replace('maxDepth: 1', 'maxDepth: 2')
        .replace('/v1', '/v2'),
    );
    const plan = await applyNativeHome({ target, baseline, candidate });
    assert.equal(plan.changes.length, 2);
    assert.equal(await readFile(original, 'utf8'), text);
    const delivery = await applyNativeHome({
      target,
      baseline,
      candidate,
      confirm: true,
    });
    assert.equal(
      await readFile(original, 'utf8'),
      text
        .replace('maxDepth: 1', 'maxDepth: 2')
        .replace("'http://localhost:9000/v1'", '"http://localhost:9000/v2"'),
    );
    await rollbackNativeHome(target, delivery.receipt!, true);
    assert.equal(await readFile(original, 'utf8'), text);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
