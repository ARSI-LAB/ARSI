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
import { agentContract } from '../../src/contracts/index.js';
import {
  nativeOptionsSchema,
  resolveNativeOptions,
} from '../../src/plugins/shared/native-agent/options.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { Binding } from '../../src/runtime/loaders/binding.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { validate } from '../../src/shared/schema.js';
import {
  agentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';

const sharedProtocolTokens = ['-', '--', '-h', '--help', '-V', '--version'];

test('native option schemas reserve only tokens supplied by the caller', () => {
  validate(nativeOptionsSchema([]), [...sharedProtocolTokens, '', '=']);
});

test('native options pass escaped environment references as literal text', (t) => {
  mockAgentEnvironment(t, {
    RSI_TEST_SET_ARG: 'expanded value',
    RSI_TEST_ESCAPED_ARG: 'literal value',
    RSI_TEST_UNSET_ARG: undefined,
  });
  assert.deepEqual(
    resolveNativeOptions(
      [
        '${RSI_TEST_SET_ARG} $${RSI_TEST_UNSET_ARG} $${RSI_TEST_ESCAPED_ARG}',
        '$5 $$',
      ],
      nativeOptionsSchema([]),
      'agent.config.options',
    ),
    {
      args: [
        'expanded value ${RSI_TEST_UNSET_ARG} ${RSI_TEST_ESCAPED_ARG}',
        '$5 $$',
      ],
      diagnosticValues: ['expanded value'],
    },
  );
});

test('native Agent bindings accept argv and reject reserved options and removed fields', async (t) => {
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);

  const resolve = (plugin: string, config: unknown) =>
    Binding.resolve({
      registry,
      name: 'agent',
      required: agentContract,
      override: { declaration: { plugin, config }, directory: '.' },
    });

  for (const [backend, options, rejected] of [
    [
      'codex',
      ['-c', 'model="named-model"'],
      [
        ['--listen=off'],
        ['help'],
        ['daemon'],
        ['proxy'],
        ['generate-internal-json-schema'],
        ['-c', 'approval_policy="on-request"'],
        ['-cproject_root_markers=[]'],
        ['--config="features".multi_agent=false'],
        ['--disable', 'multi_agent'],
      ],
    ],
    [
      'trae',
      ['-c', 'model="Seed-Code"', '--enable', 'personal_user_login'],
      [
        ['--listen=off'],
        ['--stdio'],
        ['daemon'],
        ['--worktree'],
        ['-wbranch'],
        ['--code-mode-host=ws://localhost'],
        ['--session-source', 'cli'],
        ['-c', 'approval_policy="on-request"'],
        ['-cproject_root_markers=[]'],
        ['--config="sandbox_mode"="danger-full-access"'],
        ['-c', "agents.'scout'.config_file='other.toml'"],
      ],
    ],
    [
      'claudecode',
      ['--model', 'sonnet', '--effort', 'low', '-npreview'],
      [
        ['--output-format=text'],
        ['--input-format', 'stream-json'],
        ['-p'],
        ['-pv'],
        ['-cv'],
      ],
    ],
    [
      'dsh',
      ['--session-id', 'fixture'],
      [['--profile=web'], ['--patch', 'other.json'], ['--dump-config']],
    ],
    [
      'opencode',
      ['--model', 'provider/model#high'],
      [
        ['--format=json'],
        ['--format=${RSI_TEST_OPENCODE_FORMAT}'],
        ['--server', 'http://localhost:8080'],
        ['--standalone'],
        ['--no-standalone'],
        ['--no-archived'],
        ['--wizard'],
        ['--completions', 'bash'],
        ['-ch'],
        ['-cv'],
      ],
    ],
  ] as const) {
    const plugin = `agent.${backend}`;
    assert.deepEqual(resolve(plugin, { options }).config.options, options);
    for (const forbidden of [
      ...rejected,
      ...sharedProtocolTokens.map((token) => [token]),
      ['a\0b'],
      [1],
    ]) {
      assert.throws(
        () => resolve(plugin, { options: forbidden }),
        /config.*options/,
      );
    }
    assert.throws(
      () => resolve(plugin, { model: 'obsolete' }),
      /config.*additional properties/,
    );
  }
});

test('native Agents reject unresolved and reserved arguments before launch', async (t) => {
  mockAgentEnvironment(t, {
    RSI_TEST_RESERVED_ARG: '--help',
    RSI_TEST_UNSET_ARG: undefined,
    RSI_TEST_OPENCODE_COMBINATION_VALUE: 'v${RSI_TEST_LITERAL_ARG}',
  });
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);
  const fixture = await agentFixture(async () => {
    assert.fail('must not launch a CLI for invalid options');
  });
  t.after(() => fixture.close());

  for (const backend of ['codex', 'trae', 'claudecode', 'dsh', 'opencode']) {
    for (const [option, expected, target] of [
      ['${RSI_TEST_UNSET_ARG}', /options\[0\].*RSI_TEST_UNSET_ARG/],
      ['${RSI_TEST_RESERVED_ARG}', /options.*\/0.*must match pattern/],
      [
        '-c${RSI_TEST_OPENCODE_COMBINATION_VALUE}',
        /options.*\/0.*must match pattern/,
        'opencode',
      ],
    ] as const) {
      if (target && backend !== target) continue;
      await t.test(`${backend} rejects ${option}`, async () => {
        const binding = Binding.resolve({
          registry,
          name: 'agent',
          required: agentContract,
          override: {
            declaration: {
              plugin: `agent.${backend}`,
              config: { executable: process.execPath, options: [option] },
            },
            directory: '.',
          },
        });
        const agent = await registry.createManagedOperation(
          binding.pluginId,
          binding.config,
          fixture.context,
        );
        try {
          await assert.rejects(
            agent.execute(fixture.request, fixture.context),
            expected,
          );
        } finally {
          await agent.dispose();
        }
        assert.deepEqual(binding.toJSON().config.options, [option]);
      });
    }
  }
});
