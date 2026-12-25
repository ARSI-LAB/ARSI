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

import type { AgentTool } from '../../contracts/plugin-types/agent.js';
import type {
  PluginContract,
  FileTreeFile,
  JsonObject,
} from '../../contracts/index.js';

const identifier = { type: 'string', minLength: 1 };
const descriptions: Record<string, string> = {
  plugin_inspect:
    'Read the current draftId, snapshot, permitted edits and services, bindings and contracts. Refresh before each write.',
  plugin_scaffold:
    'Create a private workspace. Pass id and contract (existing ID or a new PluginContract), optionally a destination binding. Use source:true with the current id and binding to modify a verified copy. privateHelpers lists shared files to copy into internal/.',
  plugin_build: 'Compile the captured workspace and report errors.',
  plugin_test: 'Run the workspace tests in a disposable worker.',
  plugin_validate:
    'Validate definition, schemas, tests and requested services.',
  plugin_bind:
    'Bind one tested workspace in the draft. Supply binding, plugin and config. Rebind after changing files.',
  plugin_diff: 'Show pending changes, required contracts and workspace status.',
};
export const developmentTools: AgentTool[] = Object.entries(descriptions).map(
  ([name, description]) => {
    const scaffold = name === 'plugin_scaffold';
    const bind = name === 'plugin_bind';
    const query = name === 'plugin_inspect' || name === 'plugin_diff';
    const required = query
      ? []
      : scaffold
        ? ['id', 'contract', 'draftId', 'snapshot']
        : bind
          ? ['binding', 'plugin', 'config', 'draftId', 'snapshot']
          : ['plugin'];
    const properties: JsonObject = query
      ? {}
      : {
          binding: identifier,
          draftId: identifier,
          snapshot: identifier,
          ...(scaffold
            ? {
                id: identifier,
                source: { type: 'boolean' },
                privateHelpers: { type: 'array', items: identifier },
                contract: { oneOf: [identifier, { type: 'object' }] },
              }
            : {
                plugin: identifier,
                resources: { type: 'array', items: identifier },
                config: { type: 'object' },
              }),
        };
    return {
      name,
      description,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required,
        properties,
      },
    };
  },
);
export function textFile(path: string, body: string): FileTreeFile {
  return {
    path,
    mode: process.platform === 'win32' ? 0o666 : 0o644,
    base64: Buffer.from(body).toString('base64'),
  };
}
export function scaffold(
  id: string,
  contract: PluginContract,
  isNew: boolean,
): FileTreeFile[] {
  const definition =
    "import {defineContract} from 'arsi/contracts';\nexport const contract=defineContract(" +
    JSON.stringify(contract, null, 2) +
    ');\n';
  const files: Record<string, string> = {
    'types.ts':
      "import type {JsonValue} from 'arsi/contracts';\nexport type Input=JsonValue;\nexport type Output=JsonValue;\n",
    'schema.ts':
      (isNew ? "export {contract} from './contract.js';\n" : definition) +
      "export const configSchema={type:'object'};\n",
    'service.ts':
      "import type {OperationDefinition} from 'arsi/contracts';\nimport type {Input,Output} from './types.js';\nexport const create:OperationDefinition<Input,Output>['create']=async()=>({\n async execute(input, context){return input},\n async dispose(){}\n});\n",
    'index.ts':
      "import type {OperationDefinition} from 'arsi/contracts';\nimport {contract,configSchema} from './schema.js';\nimport {create} from './service.js';\nexport default {id:" +
      JSON.stringify(id) +
      ',contract,configSchema,capabilities:{services:[],bindings:{}},create} satisfies OperationDefinition;\n',
    'tests/operation.test.ts':
      "import type {Operation} from 'arsi/contracts';\nexport default async function smoke(operation:Operation){\n if(typeof operation.execute!=='function') throw new Error('Missing operation');\n}\n",
  };
  if (isNew) files['contract.ts'] = definition;
  return Object.entries(files).map(([path, body]) =>
    textFile('plugins/' + id + '/' + path, body),
  );
}
