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
import type { DoctorRule } from '../../src/contracts/index.js';
import { runDoctorRules } from '../../src/runtime/doctor/rules.js';

test('an inconclusive probe preserves its reason and allows the next rule to run', async () => {
  const report = await runDoctorRules(
    [
      {
        id: 'listing',
        reason: 'Alias unavailable in the catalog.',
        check: async () => 'unchecked' as const,
      },
      { id: 'next', reason: 'Should run.', check: () => true },
    ],
    new AbortController().signal,
  );
  assert.deepEqual(report.checks, [
    {
      id: 'listing',
      status: 'unchecked',
      reason: 'Alias unavailable in the catalog.',
    },
    { id: 'next', status: 'passed' },
  ]);
});

test('doctor definitions stay lazy and retain every remaining rule after failure', async () => {
  const calls: string[] = [];
  const rules: DoctorRule[] = [
    {
      id: 'url',
      check: () => {
        calls.push('url');
        return true;
      },
      reason: 'Correct serviceUrl.',
    },
    {
      id: 'prompt',
      check: async (signal) => {
        signal.throwIfAborted();
        calls.push('prompt');
        return false;
      },
      reason: 'Restore prompt.md or correct prompt.',
    },
    {
      id: 'executable',
      check: () => {
        calls.push('executable');
        return true;
      },
      reason: 'Install the executable.',
    },
    { id: 'remote', reason: 'Remote readiness is unsupported.' },
  ];
  assert.deepEqual(calls, []);
  const result = await runDoctorRules(rules, new AbortController().signal);
  assert.deepEqual(calls, ['url', 'prompt']);
  assert.deepEqual(
    result.checks.map(({ id, status }) => [id, status]),
    [
      ['url', 'passed'],
      ['prompt', 'failed'],
      ['executable', 'unchecked'],
      ['remote', 'unchecked'],
    ],
  );
  assert.equal(
    result.checks.find((check) => check.id === 'prompt')?.reason,
    'Restore prompt.md or correct prompt.',
  );
  assert.match(
    result.checks.find((check) => check.id === 'executable')?.reason ?? '',
    /prompt failed/,
  );
});

test('unsupported diagnostics do not block checks and observations are read after execution', async () => {
  let ready = false;
  const rules: DoctorRule[] = [
    { id: 'unsupported', reason: 'This diagnostic is unsupported.' },
    {
      id: 'native',
      check: () => {
        ready = true;
        return true;
      },
      reason: 'Repair the native CLI.',
      get details() {
        return { ready };
      },
    },
  ];
  const result = await runDoctorRules(rules, new AbortController().signal);
  assert.deepEqual(result.checks, [
    {
      id: 'unsupported',
      status: 'unchecked',
      reason: 'This diagnostic is unsupported.',
    },
    { id: 'native', status: 'passed', details: { ready: true } },
  ]);
});

test('doctor rejects invalid definitions and nonboolean predicate results', async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const rule: DoctorRule = {
    id: 'input',
    reason: 'Correct input.',
    check: () => {
      calls++;
      return true;
    },
  };
  await assert.rejects(runDoctorRules([rule, rule], signal), /unique/);
  assert.equal(calls, 0);
  Object.defineProperty(rule, 'check', { value: () => undefined });
  const result = await runDoctorRules(
    [
      rule,
      {
        id: 'later',
        reason: 'Later check.',
        check: () => {
          calls++;
          return true;
        },
      },
    ],
    signal,
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    result.checks.map((check) => check.status),
    ['failed', 'unchecked'],
  );
  assert.match(
    result.checks.find((check) => check.id === 'input')?.reason ?? '',
    /must return a boolean/,
  );
});
