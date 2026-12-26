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
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { parseKernelContract } from 'arsi-evaluator';
import { prepareOperatorCase } from '../../src/plugins/evaluator-operatorbench/kernel-input.js';
import { parseKernelExecution } from '../../src/plugins/shared/kernel-execution.js';
import { loadOperatorTask } from '../../src/plugins/shared/operator-task.js';

const selected = { id: 'fixed', seed: 42 };
const fp16 = { shape: [2], dtype: 'float16' };
const output = { ...fp16, contiguous: true, independent: true };

async function taskFiles(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'operator-task-tensors-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'problem.py'), '# reference\n');
  await writeFile(join(directory, 'test.py'), '# tests\n');
  async function load(
    inputs: unknown[],
    result: unknown = output,
    nonFinite?: unknown,
  ) {
    const definition = {
      schemaVersion: 'rsi.kernel-task/v1',
      id: 'tensor',
      cases: [selected],
      contract: { inputs, output: result, inputUnmodified: true, nonFinite },
    };
    await writeFile(join(directory, 'task.json'), JSON.stringify(definition));
    return loadOperatorTask(directory);
  }
  return { directory, load };
}

test('operator task loader accepts mixed floating dtypes and scalar shapes', async (t) => {
  const { load } = await taskFiles(t);
  const inputs = [
    { dtype: 'float32', shape: [] },
    { dtype: 'bfloat16', shape: [2], contiguous: false },
  ];
  const scalar = { ...output, dtype: 'bfloat16', shape: [] };
  assert.deepEqual((await load(inputs, scalar)).definition.contract, {
    inputs: [{ ...inputs[0], contiguous: true }, inputs[1]],
    output: scalar,
    inputUnmodified: true,
  });
  for (const invalid of [
    { dtype: 'int16' },
    { shape: [0] },
    { contiguous: 'false' },
  ])
    await assert.rejects(load([{ ...fp16, ...invalid }]), /operator task/);
  await assert.rejects(
    load([fp16], { ...output, dtype: 'int64' }),
    /operator task/,
  );
  await assert.rejects(
    load([fp16], { ...output, dtype: 'float64' }),
    /operator task/,
  );
});

test('operator task identity and SDK manifest honor omitted and explicit input layout', async (t) => {
  const { directory, load } = await taskFiles(t);
  assert.equal(
    (await load([fp16])).taskDigest,
    (await load([{ ...fp16, contiguous: true }])).taskDigest,
  );
  assert.notEqual(
    (await load([fp16])).taskDigest,
    (await load([{ ...fp16, contiguous: false }])).taskDigest,
  );
  const ids = { shape: [2], dtype: 'int64', contiguous: false };
  const task = await load([fp16, ids]);
  assert.notEqual(
    task.taskDigest,
    (await load([fp16, { ...ids, dtype: 'int32' }])).taskDigest,
  );
  const sourcePath = 'kernels/source.py';
  const source = Buffer.from(
    '# λ\r\ndef kernel_function(*args): return args[0]\r\n',
  );
  await mkdir(join(directory, 'kernels'));
  await writeFile(join(directory, sourcePath), source);
  const prepare = () =>
    prepareOperatorCase({
      task,
      selected,
      execution: parseKernelExecution({
        kind: 'kernel-source',
        format: 'triton-ascend',
        entryPoint: 'kernel_function',
        artifactRef: 'source',
        directory,
        sourcePath,
        sourceFiles: [
          {
            path: sourcePath,
            sha256: createHash('sha256').update(source).digest('hex'),
          },
        ],
      }),
      manifest: join(directory, 'sdk-input', 'manifest.json'),
      operation: 'evaluate',
      editablePaths: [sourcePath],
    });
  await prepare();
  const manifest = JSON.parse(
    await readFile(join(directory, 'sdk-input', 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.tasks[0].candidate, `candidate/${sourcePath}`);
  assert.deepEqual(
    await readFile(join(directory, 'sdk-input', manifest.tasks[0].candidate)),
    source,
  );
  assert.deepEqual(manifest.tasks[0].contract.inputs, [
    { ...fp16, contiguous: true },
    ids,
  ]);
  const kernels = join(directory, 'kernels');
  const relocated = join(directory, 'relocated-kernels');
  await rename(kernels, relocated);
  await symlink(
    relocated,
    kernels,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(prepare(), /symbolic link/);
});

test('full-call replay bytes belong to the task digest and are staged outside candidate sources', async (t) => {
  const { load, directory } = await taskFiles(t);
  const original = await load([fp16]);
  await writeFile(
    join(directory, 'task.json'),
    JSON.stringify({ ...original.definition, replay: 'replay.py' }),
  );
  await writeFile(join(directory, 'replay.py'), '# immutable adapter');
  const task = await loadOperatorTask(directory);
  const source = 'def kernel_function(): pass';
  const sourcePath = 'kernel.py';
  await writeFile(join(directory, sourcePath), source);
  await prepareOperatorCase({
    task,
    selected,
    operation: 'full-call',
    editablePaths: [sourcePath],
    execution: parseKernelExecution({
      kind: 'kernel-source',
      format: 'ascendc',
      entryPoint: 'kernel_function',
      artifactRef: 'source',
      sourcePath,
      directory,
      sourceFiles: [
        {
          path: sourcePath,
          sha256: createHash('sha256').update(source).digest('hex'),
        },
      ],
    }),
    manifest: join(directory, 'sdk-input', 'manifest.json'),
  });
  const staged = JSON.parse(
    await readFile(join(directory, 'sdk-input/manifest.json'), 'utf8'),
  );
  assert.equal(staged.tasks[0].replay, 'replay.py');
  assert.equal(
    await readFile(join(directory, 'sdk-input/replay.py'), 'utf8'),
    '# immutable adapter',
  );
  await writeFile(join(directory, 'replay.py'), '# different');
  assert.notEqual(
    task.taskDigest,
    (await loadOperatorTask(directory)).taskDigest,
  );
});

test('operator task preserves ordered quantized outputs and validates every tensor', async (t) => {
  const { load } = await taskFiles(t);
  const y = { ...output, dtype: 'int8' };
  const scale = { ...output, shape: [], dtype: 'float32' };
  const task = await load([fp16], [y, scale]);
  assert.deepEqual(task.definition.contract, {
    inputs: [{ ...fp16, contiguous: true }],
    output: [y, scale],
    inputUnmodified: true,
  });
  assert.notEqual(task.taskDigest, (await load([fp16], [scale, y])).taskDigest);
  await assert.rejects(load([fp16], []), /operator task/);
  await assert.rejects(
    load([fp16], [y, { ...scale, dtype: 'float64' }]),
    /operator task/,
  );
});

test('special tensor values require an explicit match-reference contract', async (t) => {
  const { load } = await taskFiles(t);
  const original = await load([fp16]);
  const special = await load([fp16], output, 'match-reference');
  assert.notEqual(special.taskDigest, original.taskDigest);
  const contract = {
    inputs: [{ ...fp16, contiguous: true }],
    output,
    inputUnmodified: true,
    nonFinite: 'match-reference',
  };
  assert.deepEqual(special.definition.contract, contract);
  const input = { caseId: selected.id, ...contract };
  assert.deepEqual(parseKernelContract(input), input);
  await assert.rejects(load([fp16], output, 'ignore'), /nonFinite/);
});
