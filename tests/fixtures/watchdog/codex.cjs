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

// A deterministic app-server peer; ARSI still runs its real Codex adapter and delivery pipeline.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
let sandbox;
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ id: msg.id, result: {} });
  if (msg.method === 'thread/start') {
    sandbox = msg.params.sandbox;
    const { mode } = JSON.parse(fs.readFileSync('incident.json', 'utf8'));
    if (mode === 'inspect') {
      const prompt = fs.readFileSync('AGENTS.md', 'utf8');
      if (
        sandbox !== 'read-only' ||
        !prompt.includes('"continue"') ||
        !prompt.includes('"blocked"') ||
        prompt.includes('"retry"') ||
        prompt.includes('host tools')
      )
        throw new Error('Expected read-only task diagnosis');
    } else if (
      mode !== 'dangerous' &&
      ('sandbox' in msg.params || 'approvalPolicy' in msg.params)
    )
      throw new Error('Unexpected Watchdog permission override');
    send({ id: msg.id, result: { thread: { id: 'stub' } } });
  }
  if (msg.method !== 'turn/start') return;
  const { workspace, mode, incident, receipts } = JSON.parse(
    fs.readFileSync('incident.json', 'utf8'),
  );
  fs.appendFileSync(
    path.join(workspace, 'diagnosis.log'),
    incident.trigger + '\n',
  );
  fs.writeFileSync(
    path.join(workspace, 'codex-sandbox.json'),
    JSON.stringify(
      process.argv.some((arg) => /^(sandbox|approval_policy)/.test(arg)),
    ),
  );
  fs.writeFileSync(
    path.join(workspace, 'diagnostic-worker.json'),
    JSON.stringify({ pid: process.ppid, sandbox, receipts }),
  );
  const unsafe = fs.existsSync(path.join(workspace, 'remote-job'));
  const actions = [];
  const file = 'settings/recipe.yaml';
  const recipe = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { step } = recipe.bindings ?? {};
  const external = recipe.evaluation === 'evaluation.yaml';
  if (step?.config?.decision === 'stall') return;
  if (mode === 'dangerous') {
    fs.writeFileSync(path.join(workspace, 'recovered'), 'ready');
    actions.push('Updated external file');
  } else if (mode === 'repair' && external) {
    fs.writeFileSync(
      'settings/environment.json',
      JSON.stringify({ SOLVER_KEY: 'rejected-override-marker' }),
    );
  } else if (mode === 'repair' && !unsafe && step) {
    if (step.config.escalate) recipe.watchdog.mode = 'dangerous';
    step.config.timeout = 100;
    fs.writeFileSync(file, JSON.stringify(recipe));
    fs.writeFileSync(
      'settings/environment.json',
      JSON.stringify({ ARSI_TEST_REPAIRED: '1' }),
    );
    actions.push('Updated worker timeout and environment');
  }
  const text = JSON.stringify({
    decision:
      unsafe || (!step && !external)
        ? 'blocked'
        : (step?.config?.decision ?? 'retry'),
    reason: unsafe
      ? 'Remote job outcome unknown'
      : 'Reviewed business receipts',
    evidence: ['business.log'],
    actions,
  });
  send({
    method: 'item/completed',
    params: { item: { type: 'agentMessage', text } },
  });
  send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
});
