import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createAgentClaudeCode } from '../../src/plugins/agent-claudecode/service.js';
import { createAgentOpenCode } from '../../src/plugins/agent-opencode/service.js';
import { createAgentDsh } from '../../src/plugins/agent-dsh/service.js';
import { object, string } from '../../src/shared/json.js';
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
      mockAgentEnvironment(t, {
        OPENCODE_CONFIG: undefined,
        OPENCODE_CONFIG_CONTENT: undefined,
      });
      let endpoint = '';
      let launches = 0;
      const fixture = backend === 'claude' ? claudeAgentFixture : agentFixture;
      const f = await fixture(async (spec, consume) => {
        launches++;
        let connection;
        if (backend === 'claude') {
          assert.equal(spec.args.includes('--resume'), launches > 1);
          assert(spec.args.includes('mcp__arsi__submit_choice'));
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
          assert.deepEqual(config.permissions, [
            { action: 'arsi_submit_choice', resource: '*', effect: 'allow' },
          ]);
          connection = config.mcp.servers.arsi;
        } else {
          assert.equal(spec.args.includes('--session-id'), launches > 1);
          const config = JSON.parse(
            await readFile(
              spec.args[spec.args.indexOf('--patch') + 1]!,
              'utf8',
            ),
          );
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
          assert.deepEqual(listed.tools, [tool]);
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
          tools: [tool],
        },
        f.context.extend({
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
      assert.deepEqual(result, {
        text: 'Done',
        toolCalls: [{ name: tool.name, input: { choice: 'A' } }],
      });
      await assert.rejects(fetch(endpoint));
    },
  );
}

test('Claude keeps optional tools available in an ephemeral or explicitly selected session', async (t) => {
  const f = await claudeAgentFixture(async (spec, consume) => {
    assert(spec.args.includes('mcp__arsi__submit_choice'));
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
