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

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CANDIDATE_TREE_FORMAT,
  canonicalCandidateTreeDigest,
} from '../../src/plugins/shared/candidate-tree.js';
import { buildCandidateArchive } from '../../src/plugins/evaluator-gym/internal/candidate-archive.js';
import { filesApplicationDefinition } from '../../src/plugins/application-files/index.js';
import { validate } from '../../src/shared/schema.js';

const FIXED_DIGEST =
  'sha256:b930fb28fc2c52e05611563e9ee13eac72b7e9014d5b0f4a9bba4c597aff005e';

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'candidate-tree-'));
  try {
    await mkdir(join(root, 'prompt_files', 'agent'), { recursive: true });
    await writeFile(
      join(root, 'prompt_files', 'agent', 'system.md'),
      'Use evidence only.\n',
      'utf8',
    );
    await writeFile(
      join(root, 'prompt_files', 'agent', 'source-trace.md'),
      'Trace from source.\n',
      'utf8',
    );
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('candidate tree matches the cross-language digest vector', () =>
  fixture(async (root) => {
    assert.equal(await canonicalCandidateTreeDigest(root), FIXED_DIGEST);
    assert.equal(
      await canonicalCandidateTreeDigest(root, FIXED_DIGEST),
      FIXED_DIGEST,
    );
  }));

test('candidate tree accepts opaque bytes and empty files', () =>
  fixture(async (root) => {
    await writeFile(
      join(root, 'prompt_files', 'agent', 'binary.bin'),
      Buffer.from([0xff]),
    );
    await writeFile(join(root, 'prompt_files', 'agent', 'empty.md'), '');
    const digest = await canonicalCandidateTreeDigest(root);
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  }));

test('candidate tree rejects digest drift', () =>
  fixture(async (root) => {
    await assert.rejects(
      canonicalCandidateTreeDigest(root, `sha256:${'0'.repeat(64)}`),
      /digest changed/,
    );
  }));

test('candidate archive is a deterministic zip containing sorted tree files', () =>
  fixture(async (root) => {
    const first = await buildCandidateArchive(root, FIXED_DIGEST);
    const second = await buildCandidateArchive(root, FIXED_DIGEST);
    assert.deepEqual(first, second);
    assert.equal(first.subarray(0, 4).toString('hex'), '504b0304');
    assert.ok(
      first.includes(Buffer.from('prompt_files/agent/source-trace.md')),
    );
    assert.ok(first.includes(Buffer.from('prompt_files/agent/system.md')));
    assert.ok(first.includes(Buffer.from('Use evidence only.\n')));
    const eocd = first.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    assert.ok(eocd > 0);
    assert.equal(first.readUInt16LE(eocd + 10), 2);
    await assert.rejects(
      buildCandidateArchive(root, `sha256:${'0'.repeat(64)}`),
      /digest/,
    );
  }));

test('application.files exposes the fixed candidate tree format and config schema', () => {
  assert.equal(filesApplicationDefinition.id, 'application.files');
  assert.equal(CANDIDATE_TREE_FORMAT, 'candidate-tree/v1');
  validate(filesApplicationDefinition.configSchema, {
    baseline: { directory: './baseline' },
    target: { schema: './target.yaml' },
  });
});

test('application.files source scope applies harness source hygiene', async () => {
  const root = await mkdtemp(join(tmpdir(), 'application-files-source-'));
  try {
    await writeFile(
      join(root, 'target.yaml'),
      [
        'schemaVersion: rsi.target/v1',
        'id: source-test',
        'entries:',
        '  - path: src',
        '    kind: directory',
        '    description: Source files',
        '    changes: [modify]',
        '',
      ].join('\n'),
    );
    const source = join(root, 'src');
    await mkdir(source);
    await writeFile(join(source, '.env'), 'TOKEN=private\n');

    const config = {
      scope: 'source' as const,
      baseline: { directory: './src' },
      target: { schema: './target.yaml' },
    };
    const services = { rootDirectory: root } as never;
    const app = await filesApplicationDefinition.create(config, services);
    const context = { signal: new AbortController().signal } as never;
    await assert.rejects(
      app.backend.beforeCapture!(source, context),
      /private state/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
