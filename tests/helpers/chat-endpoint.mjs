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

import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

// Serve the Pi worker and test clients on loopback with no external credentials.
export async function chatEndpoint(t, answer) {
  const server = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const part of req) raw += part;
      const { model, messages, stream } = JSON.parse(raw);
      const content = answer(model, messages);
      const id = randomUUID();
      const base = {
        id,
        model,
        created: Math.floor(Date.now() / 1000),
        usage: { prompt_tokens: 250, completion_tokens: 30, total_tokens: 280 },
      };
      const reply = { role: 'assistant', content };
      if (stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const [delta, finish_reason] of [
          [reply, null],
          [{}, 'stop'],
        ])
          res.write(
            'data: ' +
              JSON.stringify({
                ...base,
                object: 'chat.completion.chunk',
                choices: [{ index: 0, delta, finish_reason }],
              }) +
              '\n\n',
          );
        res.end('data: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ...base,
            object: 'chat.completion',
            choices: [{ index: 0, message: reply, finish_reason: 'stop' }],
          }),
        );
      }
    } catch (error) {
      res.writeHead(500);
      res.end(error.message);
    }
  });
  await new Promise((ok, fail) =>
    server.once('error', fail).listen(0, '127.0.0.1', ok),
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port + '/v1';
}
