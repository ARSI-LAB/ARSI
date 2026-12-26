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

import { defineContract } from '../../../contracts/contract.js';
import type {
  OperationDefinition,
  PluginService,
  JsonObject,
  JsonValue,
} from '../../../contracts/index.js';
import { pluginServices } from '../../../contracts/plugin-evolution.js';
import { digest, object, string, strings } from '../../../shared/json.js';
import { validate, validateSchemaDefinition } from '../../../shared/schema.js';
import type { IsolationReport } from './isolation.js';

export type Metadata = Pick<
  OperationDefinition,
  'id' | 'contract' | 'configSchema' | 'capabilities' | 'concurrency'
>;
export type Bundle = {
  sourceDigest: string;
  files: Record<string, string>;
  code: string;
  map: string;
  lock: JsonObject;
  inputDigest: string;
  isolation: IsolationReport;
};
export type PluginArtifact = Bundle & { metadata: Metadata; digest: string };
export type WorkerCall = {
  id: string;
  input: JsonValue;
  signal: AbortSignal;
  grantedServices?: readonly PluginService[];
  service?: (
    method: string,
    args: JsonValue[],
    callback?: (execution: JsonObject) => Promise<void>,
    signal?: AbortSignal,
  ) => Promise<JsonValue>;
};

export function parseArtifact(value: unknown): PluginArtifact {
  const raw = object(value, 'Plugin artifact'),
    report = object(raw.isolation);
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(object(raw.files))) {
    if (typeof text !== 'string') throw new Error('Invalid plugin source');
    files[path] = text;
  }
  const artifact = {
    sourceDigest: string(raw.sourceDigest),
    files,
    code: string(raw.code),
    map: string(raw.map),
    lock: object(raw.lock),
    inputDigest: string(raw.inputDigest),
    metadata: metadata(raw.metadata),
    digest: string(raw.digest),
    isolation: {
      backend: string(report.backend),
      version: string(report.version),
      configuration: string(report.configuration),
      supported: strings(report.supported),
      effective: strings(report.effective),
    },
  };
  verifyPluginArtifact(artifact);
  return artifact;
}
export function metadata(value: unknown): Metadata {
  const data = object(value, 'plugin metadata');
  const id = string(data.id, 'plugin id');
  const contract = defineContract(data.contract);
  const configSchema =
    typeof data.configSchema === 'boolean'
      ? data.configSchema
      : object(data.configSchema, 'config schema');
  validateSchemaDefinition(configSchema, 'config schema');
  const capabilities = data.capabilities;
  const concurrency = data.concurrency;
  validate(
    {
      type: 'object',
      additionalProperties: false,
      required: ['services'],
      properties: {
        services: {
          type: 'array',
          uniqueItems: true,
          items: { enum: [...pluginServices] },
        },
        bindings: {
          type: 'object',
          additionalProperties: { type: 'string', minLength: 1 },
        },
      },
    },
    capabilities,
    'plugin capabilities',
  );
  if (concurrency !== undefined)
    validate(
      {
        type: 'object',
        additionalProperties: false,
        required: ['maxInFlight'],
        properties: { maxInFlight: { type: 'integer', minimum: 1 } },
      },
      concurrency,
      'plugin concurrency',
    );
  return {
    id,
    contract,
    configSchema,
    capabilities: capabilities as Metadata['capabilities'],
    ...(concurrency
      ? { concurrency: concurrency as Metadata['concurrency'] }
      : {}),
  };
}
export function verifyPluginArtifact(artifact: PluginArtifact): void {
  const { digest: expected, ...contents } = artifact;
  if (
    digest(contents) !== expected ||
    digest(artifact.files) !== artifact.sourceDigest
  )
    throw new Error('Plugin artifact digest mismatch');
  metadata(artifact.metadata);
}
