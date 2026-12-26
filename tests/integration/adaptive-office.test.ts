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
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { string, digest } from '../../src/shared/json.js';
import { readOfficeRun } from '../helpers/adaptive-office-evidence.js';
import {
  summarizeG3,
  validateManifest,
  type RunReceipt,
} from '../helpers/adaptive-office-report.js';

test('G3 WorkBuddy Office explicit acceptance run', async (t) => {
  const file = resolve(string(process.env.G3_MANIFEST, 'G3_MANIFEST'));
  const phase = process.env.G3_PHASE;
  if (phase !== 'directed' && phase !== 'autonomous')
    throw new Error('G3_PHASE must be directed or autonomous');
  const manifestText = await readFile(file, 'utf8');
  const manifest = await validateManifest(
    JSON.parse(manifestText),
    dirname(file),
  );
  const directory = resolve('.rsi');
  const receipts: RunReceipt[] = [];
  const manifestDigest = digest(JSON.parse(manifestText));
  const checkManifest = async (id: string) => {
    const prior = await readFile(
      join(directory, 'reports', 'g3', id, 'manifest.digest'),
      'utf8',
    );
    assert.equal(
      prior,
      manifestDigest,
      'The approved G3 stage, recipe or goal changed',
    );
  };
  if (phase === 'autonomous') {
    await checkManifest(manifest.directed.id);
    receipts.push(
      await readOfficeRun(
        directory,
        manifest.directed.id,
        'directed',
        manifest.protocol,
      ),
    );
    assert.equal(
      summarizeG3(manifest.protocol, receipts).runs[0]?.directedAcceptance,
      true,
      'Directed G3 has no confirmed proposal and independent decision',
    );
  }
  const stage = manifest[phase];
  const destination = join(directory, 'reports', 'g3', stage.id);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const resume = process.env.G3_RESUME === '1';
  const head = join(directory, 'experiments', stage.id, 'head.json');
  const existing = await stat(head).then(
    () => true,
    (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    },
  );
  assert.equal(
    existing,
    resume,
    'Choose a fresh experiment ID or resume the same committed attempt explicitly',
  );
  for (const key of [
    'MODEL_ENDPOINT',
    'MODEL_API_KEY',
    'GEPA_WORKBUDDY_SOURCE',
    'GEPA_WORKBUDDY_CACHE',
  ])
    string(process.env[key], key);
  const command = async (action: 'doctor' | 'run') => {
    const args = [
      '--plugin-dir',
      manifest.extension,
      action,
      stage.path,
      ...(action === 'run'
        ? ['--id', stage.id, ...(resume ? ['--resume'] : [])]
        : []),
    ];
    const log = join(destination, action + '-' + Date.now() + '.log');
    const fs = await import('node:fs/promises');
    const handle = await fs.open(log, 'wx', 0o600);
    try {
      const { spawn } = await import('node:child_process');
      const child = spawn(
        process.execPath,
        [resolve('dist/src/entries/cli/main.js'), ...args],
        {
          stdio: ['ignore', handle.fd, handle.fd],
          signal: t.signal,
          timeout:
            action === 'doctor' ? 600000 : (stage.hours * 3600 + 600) * 1000,
        },
      );
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      if (code !== 0)
        throw new Error('G3 ' + action + ' failed. Inspect ' + log);
    } finally {
      await handle.close();
    }
  };
  if (resume) await checkManifest(stage.id);
  await command('doctor');
  assert.ok(
    (await readFile(file, 'utf8')) === manifestText,
    'G3 manifest changed after preflight',
  );
  await validateManifest(JSON.parse(manifestText), dirname(file));
  if (!resume)
    await writeFile(join(destination, 'manifest.digest'), manifestDigest, {
      flag: 'wx',
      mode: 0o600,
    });
  let failure: unknown;
  try {
    await command('run');
  } catch (error) {
    failure = error;
  }
  try {
    receipts.push(
      await readOfficeRun(directory, stage.id, phase, manifest.protocol),
    );
    const report = summarizeG3(manifest.protocol, receipts);
    const path = join(destination, 'report.json');
    await writeFile(
      path,
      JSON.stringify(
        {
          manifestDigest,
          protocol: manifest.protocol,
          stage: {
            phase,
            id: stage.id,
            rounds: stage.rounds,
            hours: stage.hours,
            tasks: stage.tasks,
          },
          ...report,
        },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
    t.diagnostic('G3 report saved to ' + path);
    if (!failure) {
      const result = report.runs.at(-1)!;
      assert.equal(
        result.protocolMatched,
        true,
        'Incomplete official evaluation',
      );
      if (phase === 'directed')
        assert.equal(
          result.directedAcceptance,
          true,
          'Missing G3 use evidence',
        );
    }
  } catch (error) {
    if (failure)
      throw new AggregateError(
        [failure, error],
        'G3 failed and no verified report is available',
      );
    throw error;
  }
  if (failure) throw failure;
});
