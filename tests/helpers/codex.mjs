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

// Run from the repository root with Node and an installed Codex CLI (tested on Linux with 0.177.3).
// ARSI_TEST_CODEX_CLI=/absolute/path/to/codex node --import tsx --test tests/integration/codex-*.test.mjs
// Only the local Responses and MCP fixtures are needed. Do not inherit an account or provider credentials.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { applyCodexHome } from '../../src/plugins/application-harness/native/index.ts';

const executable = process.env.ARSI_TEST_CODEX_CLI;
export const codexOptions = {
  skip:
    !executable && 'Set ARSI_TEST_CODEX_CLI to the installed Codex executable',
  timeout: 180000,
};

export async function write(file, text) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, { mode: 0o600 });
}

export async function replace(file, from, to) {
  const original = await readFile(file, 'utf8');
  const updated = original.replace(from, to);
  assert.notEqual(updated, original, 'Missing fixture field in ' + file);
  await write(file, updated);
}

export async function change(
  target,
  expectedVersion,
  id,
  baseline,
  candidate,
  operation,
) {
  const { receipt, changes } = await applyCodexHome({
    target,
    baseline,
    candidate,
    expectedVersion,
    only: [id],
    confirm: true,
    operations: { [id]: [operation] },
    ...(operation === 'delete' ? { allowRemoval: [id] } : {}),
  });
  assert.ok(
    receipt &&
      changes.length &&
      changes.every((c) => c.operation === operation),
    operation + ' ' + id,
  );
  return receipt;
}

function respond(res, reply) {
  const id = randomUUID();
  const item =
    typeof reply === 'string'
      ? {
          type: 'message',
          id: 'msg_' + id,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: reply, annotations: [] }],
        }
      : {
          type: 'function_call',
          id: 'fc_' + id,
          call_id: 'call_' + id,
          status: 'completed',
          name: reply.name,
          namespace: reply.namespace,
          arguments: JSON.stringify(reply.args),
        };
  const response = {
    id: 'resp_' + id,
    object: 'response',
    status: 'in_progress',
    output: [],
  };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    { type: 'response.created', response },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: { ...response, status: 'completed', output: [item] },
    },
  ])
    res.write(
      'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n',
    );
  res.end();
}

export async function codex(t, mcp) {
  assert.ok(
    isAbsolute(executable),
    'ARSI_TEST_CODEX_CLI must be an absolute path',
  );
  const root = await realpath(await mkdtemp(join(tmpdir(), 'arsi-codex-')));
  const home = join(root, '.codex');
  const config = join(home, 'config.toml');
  let reply, failure;
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST') return res.writeHead(405).end();
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (req.url === '/v1/responses') return respond(res, await reply(body));
      if (mcp) return mcp(req.url, body, res);
      res.writeHead(404).end();
    } catch (error) {
      failure ??= error;
      res.writeHead(500).end();
    }
  });
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  await write(
    config,
    `model = "gpt-5.4"
model_provider = "probe"
check_for_update_on_startup = false
[analytics]
enabled = false
[feedback]
enabled = false
[model_providers.probe]
name = "Local probe"
wire_api = "responses"
base_url = "${origin}/v1"
env_key = "PROBE_KEY"
`,
  );
  async function cli(...args) {
    const child = promisify(execFile)(executable, args, {
      cwd: await mkdtemp(join(root, 'run-')),
      timeout: 30000,
      env: {
        HOME: root,
        USERPROFILE: root,
        CODEX_HOME: home,
        PATH: process.env.PATH,
        PROBE_KEY: 'fixture-only',
        HTTP_PROXY: 'http://127.0.0.1:1',
        HTTPS_PROXY: 'http://127.0.0.1:1',
        NO_PROXY: '127.0.0.1,localhost',
      },
    });
    child.child.stdin.end();
    const result = await child.catch((error) => {
      throw failure ?? error;
    });
    if (failure) throw failure;
    return result.stdout;
  }
  async function run(prompt, answer = () => 'Done') {
    const inputs = [];
    reply = (body) => {
      const input = JSON.stringify(body.input);
      inputs.push(input);
      return answer(input, inputs.length, body.tools);
    };
    const raw = await cli(
      'exec',
      '--ephemeral',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      prompt,
    );
    const events = raw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const items = events
      .filter((e) => e.type === 'item.completed')
      .map((e) => e.item);
    assert.ok(inputs.length, 'No requests to the local Responses fixture');
    // A broken session must not look like a successfully disabled resource.
    const failed = events.find((event) => event.type === 'turn.failed');
    assert.ok(
      items.some((item) => item.type === 'agent_message'),
      failed?.error?.message ?? 'Codex did not complete the requested turn',
    );
    return { inputs, items };
  }
  return { root, home, config, target: { home, executable }, origin, cli, run };
}
