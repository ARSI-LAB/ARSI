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

const fs = require('node:fs');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const patch = JSON.parse(
  fs.readFileSync(args[args.indexOf('--patch') + 1], 'utf8'),
);
if (
  !args.includes('--json') ||
  args.includes('--approval-policy') ||
  args.includes('--permission-mode') ||
  !patch.some((row) => row.id === 'agent-instructions')
)
  process.exit(2);
// Model/provider and credentials must remain owned by the native profile.
assert.equal(args[args.indexOf('--profile') + 1], 'headless');
assert(
  !patch.some((row) => ['agent-default-model', 'llm-pi-ai'].includes(row.id)),
);
for (const id of ['credentials', 'authorization', 'deepseek-account'])
  assert(!patch.some((row) => row.id === id));
let input = '';
process.stdin.on('data', (chunk) => {
  input += chunk;
});
process.stdin.on('end', () => {
  const task = JSON.parse(input.split('\n\n')[0]);
  const send = (event) => process.stdout.write(JSON.stringify(event) + '\n');
  send({ type: 'session', sessionId: 'test-session' });
  if (task.goal === 'wait' || task.goal === 'background') {
    const child = spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { stdio: 'ignore' },
    );
    fs.writeFileSync('child.pid', String(child.pid));
    if (task.goal === 'wait') {
      setInterval(() => {}, 1000);
      return;
    }
    child.unref();
  }
  if (task.goal === 'malformed') {
    process.stdout.write('not-json\n');
    return;
  }
  if (task.goal === 'missing') return;
  if (task.goal === 'error') {
    send({ type: 'error', message: 'secret-do-not-log' });
    return;
  }
  send({
    type: 'status',
    phase: 'step_end',
    usage: { inputTokens: 12, outputTokens: 4 },
  });
  send({
    type: 'final',
    sessionId: 'test-session',
    reason: { kind: task.goal === 'aborted' ? 'aborted' : 'completed' },
    text: task.goal === 'invalid' ? '{"ok":"wrong"}' : '{"ok":true}',
  });
  if (task.goal === 'exit-failure') process.exitCode = 1;
});
