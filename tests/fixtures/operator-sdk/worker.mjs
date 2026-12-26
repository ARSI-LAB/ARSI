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

// Test-only device worker. These durations and identities are synthetic fixtures.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
let input = '';
for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input);
for (const [path, expected] of Object.entries(request.hashes)) {
  const actual = createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
  if (actual !== expected) throw new Error('Fixture locked source changed');
}
const source = await readFile(request.candidate, 'utf8');
const output = process.argv[process.argv.indexOf('--output') + 1];
if (
  source.includes('fixture:wait') ||
  (source.includes('fixture:stall-second') && request.seeds[0] === 9)
) {
  await mkdir(dirname(output), { recursive: true });
  await writeFile(
    new URL('./worker.started', import.meta.url),
    'Test fixture device worker started\n',
  );
  await new Promise((resolve) => setTimeout(resolve, 30000));
}
const latency = Number(
  source.includes('fixture:by-seed')
    ? request.seeds[0]
    : (/^FIXTURE_LATENCY_MS = (\d+)$/mu.exec(source)?.[1] ??
        /fixture:latency=(\d+)/u.exec(source)?.[1] ??
        10),
);
const incorrect =
  source.includes('fixture:incorrect') ||
  (source.includes('fixture:bad-guard') && request.seeds[0] === 25);
const unavailable = source.includes('fixture:infrastructure');
const ids = [
  'entry',
  'shape',
  'dtype',
  'device',
  'layout',
  'independent-output',
  'input-unmodified',
  'numerical',
];
const result = {
  operation: request.operation,
  candidateSha256: request.candidateSha256,
  referenceKind: request.referenceKind,
  timingScope: 'all-device-kernels',
  status: unavailable
    ? 'infrastructure_error'
    : incorrect
      ? 'incorrect'
      : 'passed',
  error: unavailable
    ? 'Test fixture infrastructure failure'
    : incorrect
      ? 'Test fixture numerical failure'
      : '',
  candidateMs: incorrect || unavailable ? null : latency,
  referenceMs: incorrect || unavailable ? null : 16,
  speedup: incorrect || unavailable ? null : 16 / latency,
  assessment: {
    contractSha256: request.contractSha256,
    checks: request.seeds.flatMap((seed) =>
      [0, 1].flatMap((call) =>
        ids.map((id) => ({
          id,
          seed,
          call,
          status: unavailable
            ? 'not-run'
            : incorrect && id === 'numerical'
              ? 'failed'
              : 'passed',
          message:
            incorrect && id === 'numerical' ? 'Test fixture mismatch' : '',
        })),
      ),
    ),
    effectiveProtocol: {
      seeds: request.seeds,
      rtol: request.rtol,
      atol: request.atol,
      warmup: request.warmup,
      repeat: request.repeat,
      timingScope: 'all-device-kernels',
      aggregation: 'iteration-mean',
      timingSeed: request.seeds.at(-1),
    },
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
    errorOwnership: unavailable ? 'evaluation' : incorrect ? 'candidate' : null,
  },
};
await mkdir(dirname(output), { recursive: true });
if (request.operation === 'full-call') {
  const fullMs = Number(
    /fixture:full-call=(\d+)/u.exec(source)?.[1] ?? latency,
  );
  const failed = source.includes('fixture:full-incorrect');
  const infra = source.includes('fixture:full-unavailable');
  result.timingScope = 'all-invocations-npu-events';
  result.status = infra
    ? 'infrastructure_error'
    : failed
      ? 'incorrect'
      : 'passed';
  result.error = infra
    ? 'Fixture replay device unavailable'
    : failed
      ? 'Fixture writeback mismatch'
      : '';
  result.fullCall = {
    caseId: request.caseId,
    seed: request.seeds[0],
    warmup: request.warmup,
    repeat: request.repeat,
    atol: request.atol,
    rtol: request.rtol,
    replaySha256: request.hashes[request.replay],
    invocationIds: ['call-0', 'call-1'],
    environment: result.assessment.environment,
    precisionPassed: !failed && !infra,
    samplesMs: failed || infra ? [] : Array(request.repeat).fill(fullMs),
    meanMs: failed || infra ? null : fullMs,
  };
} else if (!incorrect && !unavailable) {
  const samples = {};
  for (const [name, meanMs] of [
    ['reference', 16],
    ['candidate', latency],
  ]) {
    const rows = Array.from(
      { length: request.warmup + request.repeat },
      (_, step) => ({
        step,
        device: '0',
        stream: '1',
        name: 'TEST-FIXTURE',
        startUs: step * 100000,
        durationUs: meanMs * 1000,
      }),
    );
    const csv =
      'Step Id,Device_id,Stream ID,Name,Start Time(us),Duration(us)\n' +
      rows
        .map((r) =>
          [r.step, r.device, r.stream, r.name, r.startUs, r.durationUs].join(
            ',',
          ),
        )
        .join('\n') +
      '\n';
    const csvPath = `profile-${name}/kernel_details.csv`;
    await mkdir(dirname(output) + `/profile-${name}`, { recursive: true });
    await writeFile(dirname(output) + '/' + csvPath, csv);
    const tracePath = `profile-${name}/trace_view.json`;
    const trace = JSON.stringify(
      rows.flatMap((r) => [
        {
          ph: 'X',
          name: `ProfilerStep#${r.step}`,
          pid: 1,
          tid: 1,
          ts: r.startUs,
          dur: 90000,
        },
        {
          ph: 'X',
          name: r.name,
          pid: 2,
          tid: 1,
          ts: r.startUs,
          dur: r.durationUs,
          args: { 'Task Type': 'AI_VECTOR_CORE' },
        },
        {
          ph: 's',
          name: 'torch_to_npu',
          cat: 'async_npu',
          id: `fixture-${r.step}`,
          pid: 1,
          tid: 1,
          ts: r.startUs + 1,
        },
        {
          ph: 'f',
          name: 'torch_to_npu',
          cat: 'async_npu',
          id: `fixture-${r.step}`,
          pid: 2,
          tid: 1,
          ts: r.startUs,
        },
      ]),
    );
    await writeFile(dirname(output) + '/' + tracePath, trace);
    samples[name] = {
      tracePath,
      traceSha256: createHash('sha256').update(trace).digest('hex'),
      csvPath,
      csvSha256: createHash('sha256').update(csv).digest('hex'),
      warmup: request.warmup,
      repeat: request.repeat,
      meanMs,
      rows,
    };
  }
  result.timingEvidence = {
    schemaVersion: 2,
    method: 'profiler-flow/v1',
    ...samples,
  };
}
await writeFile(output, JSON.stringify(result) + '\n');
process.stdout.write(JSON.stringify(result) + '\n');
