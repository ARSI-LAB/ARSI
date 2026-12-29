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
import { access, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createAgentClaudeCode } from '../../src/plugins/agent-claudecode/service.js';
import { createAgentOpenCode } from '../../src/plugins/agent-opencode/service.js';
import { createAgentDsh } from '../../src/plugins/agent-dsh/service.js';
import { object, string } from '../../src/shared/json.js';
import { runtimeTools } from '../../src/runtime/services/agent-execution/runtime-tools.js';
import { fixtureMemory, fileRequest } from '../helpers/memory-tools.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import {
  agentFixture,
  claudeAgentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';

const tool = {
  name: 'submit_choice',
  description: 'Record the selected choice.',
  inputSchema: {
    type: 'object',
    properties: { choice: { type: 'string' } },
    required: ['choice'],
  },
};

for (const backend of ['claude', 'opencode', 'dsh'] as const) {
  test(
    backend +
      ' supplies MCP configuration and session arguments to a fixture client',
    async (t) => {
      const permissions = [{ action: 'bash', resource: '*', effect: 'deny' }];
      mockAgentEnvironment(t, {
        OPENCODE_CONFIG: undefined,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions }),
      });
      let endpoint = '';
      let launches = 0;
      const copies: string[] = [];
      const fixture = backend === 'claude' ? claudeAgentFixture : agentFixture;
      const f = await fixture(async (spec, consume, scope) => {
        launches++;
        if (launches === 1) {
          assert.match(spec.input, /`global_query`/);
          assert.doesNotMatch(
            spec.input,
            /visible evidence|write_session_note/,
          );
        } else {
          assert.match(spec.input, /Delivery supplement/);
          assert.doesNotMatch(spec.input, /Memory tools are available/);
        }
        let connection;
        if (backend === 'claude') {
          assert.equal(spec.args.includes('--resume'), launches > 1);
          assert(spec.args.includes('--mcp-config'));
          assert(!spec.args.includes('--allowedTools'));
          assert(!spec.args.includes('--tools'));
          assert(!spec.args.includes('--strict-mcp-config'));
          const config = JSON.parse(
            await readFile(
              spec.args[spec.args.indexOf('--mcp-config') + 1]!,
              'utf8',
            ),
          );
          connection = config.mcpServers.arsi;
        } else if (backend === 'opencode') {
          assert.equal(spec.args.includes('--session'), launches > 1);
          const config = JSON.parse(spec.env!.OPENCODE_CONFIG_CONTENT!);
          assert.equal(spec.args.includes('--fork'), launches > 1);
          assert.deepEqual(config.permissions, permissions);
          connection = config.mcp.servers.arsi;
        } else {
          assert.equal(spec.args.includes('--session-id'), launches > 1);
          assert(!spec.args.includes('--permission-mode'));
          assert(!spec.args.includes('--approval-policy'));
          const config = JSON.parse(
            await readFile(
              spec.args[spec.args.indexOf('--patch') + 1]!,
              'utf8',
            ),
          );
          for (const { id } of config) {
            assert(
              ![
                'credentials',
                'authorization',
                'deepseek-account',
                'permission',
                'approval',
                'sandbox',
              ].includes(id),
            );
          }
          connection = config
            .flatMap((patch: { insert?: unknown[] }) => patch.insert ?? [])
            .find(
              (entry: { name?: string }) =>
                entry.name === '@deepseek-ai/dsh-mcp-client',
            ).config;
        }
        const authorization = string(object(connection.headers).Authorization);
        assert(spec.diagnosticValues?.includes(authorization));
        assert(
          spec.diagnosticValues?.includes(
            authorization.slice('Bearer '.length),
          ),
        );
        endpoint = string(connection.url);
        const unauthorized = await fetch(endpoint, { method: 'POST' });
        assert.equal(unauthorized.status, 401);
        const client = new Client({ name: 'fixture', version: '1' });
        try {
          await client.connect(
            new StreamableHTTPClientTransport(new URL(endpoint), {
              requestInit: {
                headers: object(connection.headers) as Record<string, string>,
              },
            }),
          );
          const listed = await client.listTools();
          assert.deepEqual(listed.tools, [tool, ...memory.tools]);
          const opened = await client.callTool({
            name: 'global_query',
            arguments: fileRequest,
          });
          assert.ok(!opened.isError && Array.isArray(opened.content));
          const file = object(
            JSON.parse(string(object(opened.content[0]).text)),
          );
          assert.equal('text' in file, false);
          const path = join(scope.agentProject!, string(file.path));
          if (launches === 2)
            await assert.rejects(access(copies[0]!), { code: 'ENOENT' });
          copies.push(path);
          assert.equal(await readFile(path, 'utf8'), 'visible evidence');
          if (launches === 2) {
            const invalid = await client.callTool({
              name: tool.name,
              arguments: { choice: 'invalid' },
            });
            assert.equal(invalid.isError, true);
            assert.match(JSON.stringify(invalid.content), /unknown choice/);
            const valid = await client.callTool({
              name: tool.name,
              arguments: { choice: 'A' },
            });
            assert.match(JSON.stringify(valid.content), /accepted/);
          }
        } finally {
          await client.close();
        }
        const events =
          backend === 'claude'
            ? [
                {
                  type: 'result',
                  subtype: 'success',
                  is_error: false,
                  result: 'Done',
                  session_id: 's1',
                },
              ]
            : backend === 'opencode'
              ? [
                  {
                    type: 'text',
                    sessionID: 's1',
                    part: { messageID: 'm', text: 'Done' },
                  },
                  {
                    type: 'step_finish',
                    sessionID: 's1',
                    part: { messageID: 'm', reason: 'stop' },
                  },
                ]
              : [
                  { type: 'session', sessionId: 's1' },
                  {
                    type: 'final',
                    sessionId: 's1',
                    reason: { kind: 'completed' },
                    text: 'Done',
                  },
                ];
        for (const event of events)
          await consume(JSON.stringify(event), () => {});
      });
      t.after(f.close);
      const lib = new ExperienceLibrary(f.manager.directory, 'fixture');
      const ref = lib.saveMaterial({
        name: 'sample',
        view: 'execution',
        text: 'visible evidence',
      });
      const memory = await fixtureMemory(f.context, [ref]);
      const create = {
        claude: createAgentClaudeCode,
        opencode: createAgentOpenCode,
        dsh: createAgentDsh,
      }[backend];
      const agent = await create({ executable: process.execPath }, f.context);
      const calls: string[] = [];
      const result = await f.execute(
        agent,
        {
          cwd: f.directory,
          message: 'Correct the choice.',
          tools: [tool, ...memory.tools],
        },
        f.context.extend({
          [runtimeTools]: memory,
          agentDelivery: {
            missingDelivery: (accepted) =>
              accepted.length ? undefined : 'Submit a choice.',
            validateTool(name, input) {
              assert.equal(name, tool.name);
              calls.push(string(input.choice));
              if (input.choice !== 'A') throw new Error('unknown choice');
            },
          },
        }),
      );
      assert.deepEqual(calls, ['invalid', 'A']);
      assert.equal(new Set(copies).size, 2);
      for (const path of copies)
        await assert.rejects(access(path), { code: 'ENOENT' });
      assert.deepEqual(result, {
        text: 'Done',
        toolCalls: [{ name: tool.name, input: { choice: 'A' } }],
      });
      await assert.rejects(fetch(endpoint));
    },
  );
}

for (const [backend, create, option] of [
  ['Claude Code', createAgentClaudeCode, '--worktree=another-checkout'],
  ['OpenCode', createAgentOpenCode, '--dir=another-directory'],
] as const) {
  test(
    backend +
      ' rejects project overrides for Memory without capture before launch',
    async (t) => {
      const f = await agentFixture();
      t.after(f.close);
      const memory = await fixtureMemory(f.context, [], 'independent');
      const agent = await create(
        { executable: process.execPath, options: [option] },
        f.context,
      );
      await assert.rejects(
        f.execute(
          agent,
          { ...f.request, tools: memory.tools },
          f.context.extend({ [runtimeTools]: memory }),
        ),
        /project-relative tool files require a fresh local session in the supplied directory/,
      );
    },
  );
}

test('concurrent DSH Memory stages start independent sessions with the same binding', async (t) => {
  mockAgentEnvironment(t, { ARSI_TEST_PREVIOUS_SESSION: undefined });
  const directories = new Set<string>();
  let started!: () => void;
  let release!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await agentFixture(async (spec, consume, scope) => {
    directories.add(scope.agentProject!);
    assert.ok(spec.input.endsWith('\n\n' + scope.callId));
    if (scope.callId === 'first') {
      started();
      await released;
    }
    assert.ok(!spec.args.some((arg) => arg.startsWith('--session-id')));
    const sessionId = 'session-' + scope.callId;
    await consume(JSON.stringify({ type: 'session', sessionId }), () => {});
    await consume(
      JSON.stringify({
        type: 'final',
        sessionId,
        reason: { kind: 'completed' },
        text: 'Done',
      }),
      () => {},
    );
  });
  t.after(f.close);
  const run = async (callId: string) => {
    const memory = await fixtureMemory(f.context, [], 'independent');
    const directory = join(f.root, callId);
    await mkdir(directory);
    const scope = f.context.extend({
      callId,
      directory,
      [runtimeTools]: memory,
    });
    const options =
      callId === 'first'
        ? ['--session-id', '${ARSI_TEST_PREVIOUS_SESSION}']
        : ['--session-id=${ARSI_TEST_PREVIOUS_SESSION}'];
    const agent = await createAgentDsh(
      { executable: process.execPath, options },
      scope,
    );
    return f.execute(
      agent,
      { ...f.request, message: callId, tools: memory.tools },
      scope,
    );
  };
  const first = run('first');
  try {
    await Promise.race([running, first]);
    assert.equal((await run('second')).text, 'Done');
  } finally {
    release();
    await first;
  }
  assert.equal(directories.size, 2);
});

test('Claude keeps optional tools available in an ephemeral or explicitly selected session', async (t) => {
  const f = await claudeAgentFixture(async (spec, consume) => {
    assert(spec.args.includes('--mcp-config'));
    assert(!spec.args.includes('--allowedTools'));
    assert.equal(
      spec.args.includes('--no-session-persistence'),
      !spec.args.includes('--resume'),
    );
    await consume(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Done',
        session_id: 's1',
      }),
      () => {},
    );
  });
  t.after(f.close);
  for (const options of [[], ['--resume', 'prior']]) {
    const agent = await createAgentClaudeCode(
      { executable: process.execPath, options },
      f.context,
    );
    const result = await f.execute(
      agent,
      { ...f.request, tools: [tool] },
      f.context.extend({ callId: 'optional-' + options.length }),
    );
    assert.equal(result.text, 'Done');
  }
});
