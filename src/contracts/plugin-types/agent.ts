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

import type { FileTreeArtifact, FileTreeFile } from '../models/file-tree.js';
import type { JsonObject, JsonValue } from '../json.js';
import { defineContract } from '../contract.js';

export type AgentTool = {
  name: string;
  description: string;
  inputSchema: JsonObject;
};

export type AgentToolCall = {
  name: string;
  input: JsonObject;
};

/** Business checks run inside one Agent call. They may reject input but must not publish effects. */
export interface AgentDeliveryOptions {
  /** A read-only query scoped to the caller. Its result never confirms a delivery. */
  query?: {
    tool: AgentTool;
    execute(input: JsonObject, signal: AbortSignal): Promise<JsonValue>;
  };
  /** Read-only tool mode for a single candidate workspace. Queries do not count as accepted deliveries. */
  inspectFiles?(
    name: string,
    tree: FileTreeArtifact,
    signal: AbortSignal,
  ): Promise<JsonObject>;
  /** Host-generated edits are scoped to the current captured candidate and serialized by the Agent. */
  development?: {
    tools: AgentTool[];
    run(
      name: string,
      input: JsonObject,
      tree: FileTreeArtifact,
      signal: AbortSignal,
    ): Promise<{ result: JsonObject; edits?: FileTreeFile[] }>;
  };
  /** Maximum delivery supplements after the initial round. Defaults to 3, in the range 0–3. */
  maxSupplements?: number;
  /** Return 'already-accepted' to acknowledge a repeat without recording another delivery. */
  validateTool?(
    name: string,
    input: JsonObject,
    accepted: AgentToolCall[],
    signal: AbortSignal,
  ): void | 'already-accepted' | Promise<void | 'already-accepted'>;
  /** Request a supplement within this call's budget, or accept the response. */
  missingDelivery?(
    accepted: AgentToolCall[],
    text: string,
    signal: AbortSignal,
  ): string | undefined | Promise<string | undefined>;
  /** Check a captured file tree. OperationRejectedError requests repair of that path. */
  validateFile?(
    path: string,
    artifactRef: string,
    signal: AbortSignal,
  ): void | Promise<void>;
}

export type AgentInput = {
  /** Complete user task text, forwarded verbatim by the backend. */
  message: string;
  cwd: string;
  role?: string;
  /** Runtime-supplied reference material, separate from the original user task. */
  memory?: { guidance: string; findings: JsonObject[] };
  tools?: AgentTool[];
  /** Supplied to the backend only by Runtime when continuing a confirmed round. */
  sessionId?: string;
  /** Ordered relative workspace directories to capture after a successful free-text call. */
  capture?: string[];
};

export type AgentOutput = JsonObject & {
  text: string;
  snapshotRef?: string;
  sessionId?: string;
  toolCalls?: AgentToolCall[];
};

export const agentContract = defineContract({
  id: 'contract.agent',
  input_schema: {
    additionalProperties: false,
    properties: {
      cwd: { type: 'string', minLength: 1 },
      role: { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' },
      message: { type: 'string', minLength: 1, pattern: '\\S' },
      memory: {
        type: 'object',
        additionalProperties: false,
        required: ['guidance', 'findings'],
        properties: {
          guidance: { type: 'string', minLength: 1 },
          findings: { type: 'array', items: { type: 'object' } },
        },
      },
      tools: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'description', 'inputSchema'],
          properties: {
            name: { type: 'string', pattern: '^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$' },
            description: { type: 'string', minLength: 1 },
            inputSchema: {
              type: 'object',
              properties: { type: { const: 'object' } },
              required: ['type'],
            },
          },
        },
      },
      capture: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: {
          type: 'string',
          pattern: '^[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*$',
        },
      },
    },
    required: ['message', 'cwd'],
    type: 'object',
  },
  output_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['text'],
    properties: {
      text: { type: 'string' },
      snapshotRef: { type: 'string' },
      sessionId: { type: 'string' },
      toolCalls: {
        type: 'array',
        items: {
          type: 'object',
          required: ['name', 'input'],
          additionalProperties: false,
          properties: { name: { type: 'string' }, input: { type: 'object' } },
        },
      },
    },
  },
});
