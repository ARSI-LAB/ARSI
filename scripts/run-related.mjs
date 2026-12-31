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

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { stripVTControlCharacters } from 'node:util';
import { availableParallelism } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { selectMerge } from './select-related.mjs';

// Scheduling hints from full Linux runs. They never remove a test.
const priority = [
  'watchdog',
  'watchdog-supervisor',
  'proposer-operator',
  'operator-search-policy',
  'watchdog-live-review',
  'gepa-runtime',
  'external-plugins',
  'cli-home',
  'watchdog-repair-readiness',
  'operator-diagnostic',
  'operator-metrics-reflection',
  'operator-sdk',
  'operator-baseline',
  'cli-commands',
  'operator-profile',
  'doctor',
  'adaptive-plugin-tools',
  'memory-runtime',
  'watchdog-task-failure',
  'reflection-application',
  'optional-updates',
  'adaptive-anti-cheating-protocol',
  'parameter-grid-policy',
  'evaluator-cleanup',
  'evolution-boundaries',
  'gepa-feedback-sampling',
  'gepa-engineering-measurement-boundaries',
  'proposer-operator-retrieval',
  'reflection-strategy',
  'typescript-policy',
];

// The two longest files are serial. The last group runs the complete complement,
// including new and renamed test cases. Prefix alternatives must be disjoint.
const partitions = new Map([
  [
    'operator-search-policy',
    [
      '^(?:configured |Watchdog |an unavailable )',
      '^(?:three |triton-ascend search|a blank |operator delivery )',
      '^[Aa]scend',
      '^(?:operator (?!delivery )|Operator |Manager |budget |static SDK )',
    ],
  ],
  ['proposer-operator', ['^(?:operator |static |metric )']],
]);
function queue(files) {
  return files
    .flatMap((file) => {
      const stem = file
        .slice('tests/unit/'.length)
        .replace(/\.test\.(ts|mjs)$/, '');
      const rank = priority.indexOf(stem);
      const weight = rank < 0 ? 0 : priority.length - rank;
      const patterns = partitions.get(stem);
      if (!patterns) return [{ file, weight }];
      return [
        ...patterns.map((pattern) => ({
          file,
          weight,
          flag: '--test-name-pattern=' + pattern,
        })),
        { file, weight, flag: '--test-skip-pattern=' + patterns.join('|') },
      ];
    })
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));
}

async function run({ file, flag }) {
  // Invoking the file directly keeps --test out of ordinary forked CLI workers.
  const args = ['--import', import.meta.resolve('tsx'), '--test-reporter=spec'];
  if (flag) args.push(flag);
  const child = spawn(process.execPath, [...args, file], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => (log += chunk));
  }
  const [code, signal] = await once(child, 'close');
  console.log(file, flag ?? '');
  process.stdout.write(log);
  const report = stripVTControlCharacters(log);
  if (
    code !== 0 ||
    !/^ℹ tests \d+$/m.test(report) ||
    /^ *﹣ .*# Requires /m.test(report)
  ) {
    process.exitCode = 1;
    console.error(
      'Unit test did not complete successfully',
      file,
      signal ?? code,
    );
  }
}

async function main() {
  const { mode, files, reason } = selectMerge();
  console.log('Unit tests', mode, files.length, reason ?? '');
  const jobs = queue(files);
  const limit = Math.min(8, availableParallelism(), jobs.length);
  // Stagger the initial, memory-intensive workers on the eight-core runner.
  async function worker(index) {
    await delay(90 * index);
    while (jobs.length) await run(jobs.shift());
  }
  await Promise.all(Array.from({ length: limit }, (_, index) => worker(index)));
}
await main();
