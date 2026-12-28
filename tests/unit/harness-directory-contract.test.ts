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
  canonicalDirectoryDigest,
  DIRECTORY_RESOURCE_CONTRACT,
} from '../../src/plugins/application-harness/directory-contract.js';
import { candidateResourceDigest } from '../../src/plugins/application-harness/resources.js';
import { validateHarnessInputs } from '../../src/plugins/application-harness/project.js';

const FIXED_DIGEST =
  'sha256:b930fb28fc2c52e05611563e9ee13eac72b7e9014d5b0f4a9bba4c597aff005e';

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'harness-directory-'));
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

test('directory resource contract matches the cross-language digest vector', () =>
  fixture(async (root) => {
    assert.equal(await canonicalDirectoryDigest(root), FIXED_DIGEST);
    assert.equal(
      await candidateResourceDigest(
        root,
        undefined,
        undefined,
        DIRECTORY_RESOURCE_CONTRACT,
      ),
      FIXED_DIGEST,
    );
  }));

test('directory resource contract rejects nested links and non-UTF-8 content', () =>
  fixture(async (root) => {
    await writeFile(
      join(root, 'prompt_files', 'agent', 'invalid.md'),
      Buffer.from([0xff]),
    );
    await assert.rejects(canonicalDirectoryDigest(root), /UTF-8/);
  }));

test('harness input validation honors the directory resource contract', async () => {
  const root = await mkdtemp(join(tmpdir(), 'harness-directory-namespaces-'));
  try {
    await mkdir(join(root, 'prompt_files', 'agent'), { recursive: true });
    await mkdir(join(root, 'skills'), { recursive: true });
    await mkdir(join(root, 'agents'), { recursive: true });
    await mkdir(join(root, 'tools'), { recursive: true });
    await writeFile(
      join(root, 'prompt_files', 'agent', 'system.md'),
      'Use evidence only.\n',
      'utf8',
    );
    await writeFile(join(root, 'skills', 'npu.md'), 'NPU skill.\n', 'utf8');
    await writeFile(join(root, 'agents', 'source.md'), 'Source.\n', 'utf8');
    await writeFile(join(root, 'tools', 'kb.md'), 'KB.\n', 'utf8');

    await validateHarnessInputs({
      root: 'resources',
      baseline: { directory: root },
      resourceContract: DIRECTORY_RESOURCE_CONTRACT,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
