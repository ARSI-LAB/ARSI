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

import { visitConfigValues } from '../../shared/config-fields.js';
import type { PluginArtifact } from '../services/plugin-execution/artifact.js';
import type { PluginGrant } from '../../contracts/plugin-evolution.js';
import type {
  Binding,
  JsonObject,
  PluginRuntime,
  EvaluationProtocol,
  RuntimeContext,
} from '../../contracts/index.js';
import type { PluginChange } from './plugin-tools.js';
import type { Registry } from '../registry/index.js';
import { digest, object, string } from '../../shared/json.js';
import { ResidentWorker } from '../services/plugin-execution/worker-lifecycle.js';
import { parseArtifact } from '../services/plugin-execution/artifact.js';
import { permits, workerServices } from '../manager/capabilities.js';
import { validate } from '../../shared/schema.js';
export function pluginSnapshot(
  parent: JsonObject,
  changes: PluginChange[],
): JsonObject {
  const prior = object(object(parent.transition ?? {}).plugins ?? {});
  const next = { ...prior };
  for (const { artifact, binding, ...change } of changes) {
    next[binding] = {
      ...change,
      ref: 'artifact:' + digest(artifact),
      digest: artifact.digest,
      contract: object(artifact.metadata.contract),
    };
  }
  return next;
}
export type PluginInstaller = (
  snapshot: JsonObject,
) => Promise<Record<string, Binding>>;
/** Installs sealed definitions in one experiment's private registry. Instances start during Manager preparation. */
export function installer(
  registry: Registry,
  ctx: RuntimeContext,
  runtime: PluginRuntime,
  protocol?: EvaluationProtocol,
): PluginInstaller {
  const registered = new Set<string>();
  return async (snapshot) => {
    const result: Record<string, Binding> = {};
    for (const [binding, raw] of Object.entries(snapshot)) {
      const entry = object(raw);
      const artifact = parseArtifact(
        await ctx.artifacts.readJson(string(entry.ref)),
      );
      const { metadata } = artifact;
      if (
        entry.digest !== artifact.digest ||
        entry.plugin !== metadata.id ||
        digest(entry.contract) !== digest(metadata.contract)
      )
        throw new Error('Plugin revision identity mismatch');
      const config = object(entry.config);
      validate(metadata.configSchema, config, 'Revision plugin config');
      const grant = (entry.action === 'add'
        ? runtime.added
        : runtime.bindings?.[binding]) ?? { services: [], invoke: [] };
      const requested = metadata.capabilities!;
      for (const method of requested.services)
        permits(grant, requested, method);
      const id = 'generated.' + digest({ binding, entry });
      result[binding === 'memory' ? '_memory' : binding] = {
        plugin: id,
        config,
      };
      if (registered.has(id)) continue;
      registerArtifact(
        registry,
        id,
        binding,
        artifact,
        config,
        runtime,
        grant,
        protocol,
      );
      registered.add(id);
    }
    return result;
  };
}

async function validateResult(
  contract: string,
  input: import('../../contracts/json.js').JsonValue,
  output: import('../../contracts/json.js').JsonValue,
  ctx: RuntimeContext,
  owned: Set<string>,
): Promise<void> {
  if (contract === 'contract.proposer') {
    const result = object(output);
    const parent = string(object(input).parent);
    if (result.status === 'no-change' && result.candidateRef !== parent)
      throw new Error('Invalid unmodified parent');
    const created =
      result.status === 'batch' && Array.isArray(result.candidates)
        ? result.candidates
        : result.status === 'created'
          ? [result]
          : [];
    for (const candidate of created)
      if (!owned.has(string(object(candidate).candidateRef)))
        throw new Error('Denied candidate outside this proposal');
  }
  if (contract === 'contract.agentbench') {
    const measurement = await ctx.facts.read(
      'measurements',
      string(object(output).measurementRef),
    );
    if (
      measurement.callId !== ctx.callId ||
      measurement.experimentId !== ctx.experimentId ||
      measurement.candidateRef !== object(input).candidateRef
    )
      throw new Error('Denied borrowed measurement');
  }
  if (contract === 'contract.selector-metrics') {
    const source = object(input),
      result = object(output);
    const group = result.accepted
      ? source.candidateMeasurementRefs
      : source.incumbentMeasurementRefs;
    const ref = Array.isArray(group)
      ? group[0]
      : result.accepted
        ? source.candidateMeasurementRef
        : source.incumbentMeasurementRef;
    if (
      Array.isArray(group) &&
      digest(group) !== digest(result.selectedMeasurementRefs)
    )
      throw new Error('Denied unrelated repeated selection');
    const selected = await ctx.facts.read('measurements', string(ref));
    if (
      result.selectedCandidateRef !== selected.candidateRef ||
      result.measurementRef !== ref
    )
      throw new Error('Denied unrelated selection');
  }
}

export function registerArtifact(
  registry: Registry,
  id: string,
  binding: string,
  artifact: PluginArtifact,
  config: JsonObject,
  runtime: PluginRuntime,
  grant: PluginGrant,
  protocol?: EvaluationProtocol,
): void {
  const metadata = artifact.metadata;
  const requested = metadata.capabilities!;
  // Package resources are sealed in the artifact. Never resolve their names against the host Recipe directory.
  const configSchema = structuredClone(metadata.configSchema);
  visitConfigValues(
    configSchema,
    config,
    (_path, _value, schema) => {
      delete schema['x-rsi-path'];
    },
    { includeMissing: true },
  );
  registry.registerOperation({
    ...metadata,
    configSchema,
    id,
    implementationDigest: artifact.digest,
    async create(config, host) {
      const worker = await ResidentWorker.start(
        artifact,
        {
          binding,
          config,
          experimentId: host.experimentId,
          execution: runtime.execution,
          timeoutMs: runtime.workerTimeoutSeconds * 1000,
        },
        grant,
        host.signal,
        async (worker) => {
          await host.facts.write('plugin-loads', id, {
            experimentId: host.experimentId,
            binding,
            digest: worker.digest,
            pid: worker.pid,
            backend: artifact.isolation.backend,
          });
        },
      );
      return {
        async execute(input, context) {
          const owned = new Set<string>();
          const result = await worker.execute({
            id: context.callId,
            signal: context.signal,
            grantedServices: context.grantedServices,
            input,
            service: workerServices(
              context,
              input,
              grant,
              requested,
              protocol,
              config,
              owned,
              metadata.contract.id,
            ),
          });
          await validateResult(
            metadata.contract.id,
            input,
            result,
            context,
            owned,
          );
          return result;
        },
        dispose: worker.dispose,
      };
    },
  });
}
