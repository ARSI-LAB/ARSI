#!/usr/bin/env node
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

// Test-only msprof boundary: synthetic CSV/trace and replay metadata; no NPU execution.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
// Model a Triton-Ascend compiler without the optional UB diagnostic flag.
if (process.env.ENABLE_PRINT_UB_BITS === 'true')
  throw new Error('Unsupported --enable-print-memory-allocated-size');
const args = process.argv.slice(2);
const output = args
  .find((value) => value.startsWith('--output='))
  ?.slice('--output='.length);
const application = args
  .find((value) => value.startsWith('--application='))
  ?.slice('--application='.length);
const [, requestPath, resultPath] =
  application?.match(/ --request (.+) --output (.+)$/u) ?? [];
if (!output || !requestPath || !resultPath)
  throw new Error('Missing fixture msprof arguments');
const request = JSON.parse(await readFile(requestPath, 'utf8'));
for (const [path, expected] of Object.entries(request.hashes)) {
  const actual = createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
  if (actual !== expected) throw new Error('Fixture diagnostic source changed');
}
const source = await readFile(request.candidate, 'utf8');
if (!source.includes('fixture:profile-unavailable')) {
  const profile = join(output, 'OPPROF_test_fixture');
  await mkdir(profile, { recursive: true });
  await writeFile(
    join(profile, 'PipeUtilization.csv'),
    'block_id,sub_block_id,aiv_vec_ratio,aiv_scalar_ratio,aiv_mte2_ratio,aiv_mte3_ratio,aiv_time(us)\n0,vector,0.7,0.2,0.4,0.1,10\n',
  );
  await writeFile(
    join(profile, 'L2Cache.csv'),
    'block_id,sub_block_id\n0,vector\n',
  );
  await writeFile(
    join(profile, 'ResourceConflictRatio.csv'),
    'block_id,aiv_vec_wait_ratio\n0,0.1\n',
  );
  if (!args.includes('--aic-metrics=Default'))
    await writeFile(
      join(profile, 'trace.json'),
      JSON.stringify({
        traceEvents: [{ pid: 'core0.veccore0', tid: 'VECTOR', ts: 0, dur: 10 }],
      }),
    );
  await writeFile(
    resultPath,
    JSON.stringify({
      seed: request.seeds[0],
      warmup: request.warmup,
      inputUnmodified: request.inputUnmodified,
      requestedLogicalDevice: 0,
      logicalDevice: 0,
      deviceCount: 1,
      capture: {
        method: 'mstx',
        range: 'rsi_operator_profile',
        toolId: 4097,
        rangeId: 0,
        warmupCompleted: request.warmup,
        callsInRange: 1,
      },
      deviceName: 'TEST-FIXTURE',
      inputContract: 'unchanged problem.get_inputs',
      environment: Object.fromEntries(
        [
          'python',
          'torch',
          'torchNpu',
          'triton',
          'cann',
          'driver',
          'device',
          'visibleDevices',
        ].map((key) => [key, 'TEST-FIXTURE']),
      ),
    }),
  );
}
