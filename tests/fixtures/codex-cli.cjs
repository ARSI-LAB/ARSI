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
const path = require('node:path');
const readline = require('node:readline');
const config = JSON.parse(
  fs.readFileSync(path.join(process.env.CODEX_HOME, 'fixture.json'), 'utf8'),
);
function exitDuring(phase) {
  if (config.exitPhase !== phase || !config.remainingExits) return;
  config.remainingExits--;
  fs.writeFileSync(
    path.join(process.env.CODEX_HOME, 'fixture.json'),
    JSON.stringify(config),
  );
  process.exit(42);
}
exitDuring('startup');
const args = process.argv.slice(2);
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const history = [];
let model = config.model;
let threadParams;
const generate = async () => {
  if (config.turnFailure) {
    send({
      method: 'turn/completed',
      params: {
        turn: {
          status: 'failed',
          error: { message: 'Authentication expired' },
        },
      },
    });
    return;
  }
  if (config.approvalRequired) {
    send({
      id: 0,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread', turnId: 'turn' },
    });
    return;
  }
  const provider = config.model_providers[config.model_provider];
  const headers = {
    authorization: 'Bearer ' + process.env.RSI_CODEX_TEST_KEY,
    'x-user-setting': 'preserved',
  };
  let response;
  for (let attempt = 0; attempt <= config.requestMaxRetries; attempt++) {
    response = await fetch(provider.base_url + '/responses', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        input: history,
        instructions: config.systemInstructions,
        developer_instructions: config.developerInstructions,
        reasoning: { effort: config.model_reasoning_effort },
        tools: [{ type: 'function', name: 'exec_command' }],
        stream: true,
        store: true,
      }),
    });
    if (response.ok || response.status < 500) break;
    await response.body.cancel();
  }
  if (!response.ok) {
    send({ method: 'turn/completed', params: { turn: { status: 'failed' } } });
    return;
  }
  const events = (await response.text())
    .split('\n')
    .filter((x) => x.startsWith('data: '))
    .map((x) => JSON.parse(x.slice(6)));
  const completed = events.find((x) => x.type === 'response.completed');
  if (!completed) {
    send({ method: 'turn/completed', params: { turn: { status: 'failed' } } });
    return;
  }
  const item = completed.response.output[0];
  send({
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: 'thread',
      tokenUsage: {
        total: {
          inputTokens: completed.response.usage.input_tokens,
          outputTokens: completed.response.usage.output_tokens,
          totalTokens: completed.response.usage.total_tokens,
        },
        last: {
          inputTokens: completed.response.usage.input_tokens,
          outputTokens: completed.response.usage.output_tokens,
          totalTokens: completed.response.usage.total_tokens,
        },
      },
    },
  });
  send({
    method: 'item/completed',
    params: {
      item: {
        type: 'agentMessage',
        text: item.content[0].text,
        phase: 'final_answer',
      },
    },
  });
  send({
    method: 'turn/completed',
    params: { turn: { status: 'completed' } },
  });
};
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  (async () => {
    if (request.method === 'initialize') send({ id: request.id, result: {} });
    else if (request.method === 'thread/start') {
      if (config.rpcError) {
        send({
          id: request.id,
          error: { code: -32602, message: 'Model unavailable' },
        });
        return;
      }
      threadParams = request.params;
      model = threadParams.model ?? config.model;
      config.model_reasoning_effort =
        threadParams.config?.model_reasoning_effort ??
        config.model_reasoning_effort;
      send({
        id: request.id,
        result: {
          thread: { id: 'thread' },
          model,
          modelProvider: config.model_provider,
          reasoningEffort: config.model_reasoning_effort,
        },
      });
    } else if (request.method === 'turn/start') {
      fs.writeFileSync(
        path.join(config.auditDirectory, 'execution.json'),
        JSON.stringify({
          dir: process.cwd(),
          pid: process.pid,
          home: process.env.CODEX_HOME,
          registeredCore: process.env.CODEX_WINDOWS_REGISTERED_CORE ?? null,
          args,
          thread: threadParams,
          turn: request.params,
        }),
      );
      exitDuring('turn');
      history.push(...request.params.input);
      send({ id: request.id, result: {} });
      await generate();
    }
  })().catch(() => process.exit(1));
});
