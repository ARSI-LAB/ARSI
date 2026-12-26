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

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type {
  AgentInput,
  AgentOutput,
  RuntimeContext,
} from '../../../contracts/index.js';
import { object } from '../../../shared/json.js';
import { availableAgentTools } from '../../../shared/agent-delivery.js';

export interface AgentToolEndpoint {
  url: string;
  headers: { Authorization: string };
}

/** Each native CLI gets an authenticated loopback MCP endpoint for its own invocation. */
export async function withAgentToolServer(
  request: AgentInput,
  context: RuntimeContext,
  run: (endpoint?: AgentToolEndpoint) => Promise<AgentOutput>,
): Promise<AgentOutput> {
  const tools = request.tools;
  if (!tools?.length) return run();
  context.signal.throwIfAborted();
  const authorization = 'Bearer ' + randomBytes(32).toString('hex');
  const pending = new Set<Promise<unknown>>();
  const server = createServer(async (req, res) => {
    if (req.url !== '/mcp' || req.headers.authorization !== authorization) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const mcp = new Server(
      { name: 'arsi', version: '1' },
      { capabilities: { tools: {} } },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    mcp.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: availableAgentTools(context, tools).map((tool) => ({
        ...tool,
        inputSchema: { ...tool.inputSchema, type: 'object' as const },
      })),
    }));
    mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      try {
        context.signal.throwIfAborted();
        const call = context.callAgentTool(
          params.name,
          object(params.arguments ?? {}),
        );
        pending.add(call);
        try {
          const result = await call;
          return {
            content: [
              {
                type: 'text',
                text:
                  typeof result === 'string' ? result : JSON.stringify(result),
              },
            ],
          };
        } finally {
          pending.delete(call);
        }
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }
    });
    try {
      await mcp.connect(transport);
      res.once('close', () => {
        void mcp.close();
      });
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const closed = new Promise<void>((resolve) => server.once('close', resolve));
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  context.signal.addEventListener('abort', close, { once: true });
  try {
    context.signal.throwIfAborted();
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Cannot bind Agent tool server');
    return await run({
      url: 'http://127.0.0.1:' + address.port + '/mcp',
      headers: { Authorization: authorization },
    });
  } finally {
    context.signal.removeEventListener('abort', close);
    close();
    await closed;
    await Promise.allSettled(pending);
  }
}
