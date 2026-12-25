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
import { randomUUID } from 'node:crypto';
import { appendFile, cp, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applyCodexHome,
  discover,
  rollbackCodexHome,
} from '../../src/plugins/application-harness/native/index.ts';
import { change, codex, codexOptions, replace } from '../helpers/codex.mjs';

const names = ['verify_receipt', 'optional_audit'];
const id = 'mcpServers/proof';

// Both endpoints offer both tools. Only the Codex allow list can restrict a call.
function service(trial, path, { id, method, params }, res) {
  trial.routes.add(path);
  trial.methods.add(method);
  if (method === 'notifications/initialized') return res.writeHead(202).end();
  let result;
  if (method === 'initialize') {
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'proof', version: '1.0.0' },
    };
  } else if (method === 'tools/list') {
    result = {
      tools: names.map((name) => ({
        name,
        description: 'Read ' + name,
        annotations: {
          readOnlyHint: true,
          openWorldHint: false,
          destructiveHint: false,
        },
        inputSchema: {
          type: 'object',
          properties: { challenge: { type: 'string' } },
          required: ['challenge'],
          additionalProperties: false,
        },
      })),
    };
  } else if (method === 'tools/call') {
    assert.equal(params.arguments.challenge, trial.challenge);
    const receipt = randomUUID();
    trial.calls.push({ name: params.name, receipt });
    result = { content: [{ type: 'text', text: receipt }] };
  }
  res.writeHead(200, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      ...(result
        ? { result }
        : { error: { code: -32601, message: 'Method not found' } }),
    }),
  );
}

async function fixture(t, suffix = '') {
  let trial;
  const { root, config, origin, target, run } = await codex(
    t,
    (path, body, res) => service(trial, path, body, res),
  );
  await appendFile(
    config,
    `\n[mcp_servers.proof]
url = "${origin}/base"
enabled = true
enabled_tools = ["verify_receipt", "optional_audit"]${suffix}
`,
  );
  const original = await readFile(config, 'utf8');
  const { directory: baseline, metadata } = await discover(
    'codex',
    async () => root,
    undefined,
    target,
  );
  assert.ok(metadata.resources.includes(id));
  const verify = async (phase, path = '/base') => {
    trial = {
      challenge: randomUUID(),
      routes: new Set(),
      methods: new Set(),
      calls: [],
    };
    const limited = path === '/chosen';
    const expected = !path ? [] : limited ? names.slice(0, 1) : names;
    const { items, inputs } = await run(
      'Use both proof tools.',
      (input, index, tools) => {
        if (index === 1) {
          const offered =
            tools
              .find((tool) => tool.name === 'mcp__proof')
              ?.tools.map((t) => t.name) ?? [];
          assert.deepEqual(
            offered.sort(),
            [...expected].sort(),
            phase + ' advertised tools',
          );
        }
        // Request even hidden tools so a UI-only allow list cannot pass.
        if (index <= names.length)
          return {
            namespace: 'mcp__proof',
            name: names[index - 1],
            args: { challenge: trial.challenge },
          };
        return trial.calls[0]?.receipt ?? 'No tools';
      },
    );
    assert.deepEqual(
      [...trial.routes],
      path ? [path] : [],
      phase + ' endpoint',
    );
    assert.deepEqual(
      trial.calls.map((c) => c.name),
      expected,
      phase + ' server calls',
    );
    assert.deepEqual(
      items
        .filter(
          (i) =>
            i.type === 'mcp_tool_call' &&
            i.server === 'proof' &&
            i.status === 'completed',
        )
        .map((i) => i.tool),
      expected,
      phase + ' client calls',
    );
    if (!path) return;
    assert.ok(
      trial.methods.has('initialize') && trial.methods.has('tools/list'),
      phase + ' handshake',
    );
    for (const { receipt } of trial.calls)
      assert.ok(inputs.at(-1).includes(receipt), phase + ' tool result');
    assert.equal(
      /unsupported call:[^"]*optional_audit/u.test(inputs.at(-1)),
      limited,
      phase + ' denied tool',
    );
    assert.ok(
      items.some(
        (i) => i.type === 'agent_message' && i.text === trial.calls[0].receipt,
      ),
      phase + ' final receipt',
    );
  };
  return {
    root,
    config,
    original,
    target,
    baseline,
    version: metadata.version,
    verify,
  };
}

test(
  'Codex routes MCP calls to the selected endpoint, enforces its allow list and restores both',
  codexOptions,
  async (t) => {
    const { root, config, original, target, baseline, version, verify } =
      await fixture(t, ' # keep suffix');
    const candidate = join(root, 'candidate');
    await cp(baseline, candidate, { recursive: true });
    await replace(join(candidate, 'mcp/proof.json'), '/base', '/chosen');
    await replace(
      join(candidate, 'native/config.toml'),
      /,\s*"optional_audit"/u,
      '',
    );
    await verify('baseline');
    const { receipt } = await applyCodexHome({
      target,
      baseline,
      candidate,
      expectedVersion: version,
      only: [id],
      confirm: true,
    });
    await verify('candidate', '/chosen');
    await rollbackCodexHome(target, receipt, true);
    await verify('rollback');
    assert.equal(await readFile(config, 'utf8'), original);
  },
);

test(
  'Codex stops contacting disabled or deleted MCP servers and resumes after restoration',
  codexOptions,
  async (t) => {
    const { root, config, original, target, baseline, version, verify } =
      await fixture(t);
    const empty = join(root, 'empty'),
      disabled = join(root, 'disabled');
    await mkdir(empty);
    await cp(baseline, disabled, { recursive: true });
    await replace(
      join(disabled, 'native/config.toml'),
      'enabled = true',
      'enabled = false',
    );
    const apply = (from, to, op) => change(target, version, id, from, to, op);
    await apply(baseline, disabled, 'disable');
    await verify('disabled', null);
    await apply(disabled, baseline, 'enable');
    await verify('enabled');
    const removed = await apply(baseline, empty, 'delete');
    await verify('deleted', null);
    const added = await apply(empty, baseline, 'create');
    await verify('created');
    await rollbackCodexHome(target, added, true);
    await verify('creation rolled back', null);
    await rollbackCodexHome(target, removed, true);
    await verify('deletion rolled back');
    assert.equal(await readFile(config, 'utf8'), original);
  },
);
