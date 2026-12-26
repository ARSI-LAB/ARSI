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

import { oncePerEffect } from '../services/plugin-execution/rpc.js';
import { parseFileTree } from '../../contracts/models/file-tree.js';
import {
  projectMarker,
  publishAgentProject,
} from '../../shared/agent-project.js';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  JsonObject,
  JsonValue,
  PluginGrant,
  RuntimeContext,
  PluginCapabilities,
  EvaluationProtocol,
} from '../../contracts/index.js';
import { digest, object, string, strings } from '../../shared/json.js';

export function permits(
  grant: PluginGrant,
  requested: PluginCapabilities,
  method: string,
): void {
  if (
    !requested.services.some((s) => s === method && grant.services.includes(s))
  )
    throw new Error('Denied plugin capability ' + method);
}
export function containsRef(input: JsonValue, ref: string): boolean {
  if (input === ref) return true;
  return (
    !!input &&
    typeof input === 'object' &&
    Object.values(input).some((item) => containsRef(item, ref))
  );
}
export async function assertTraining(
  ctx: Scoped,
  ref: string,
  protocol: EvaluationProtocol | undefined,
  training?: readonly string[],
): Promise<JsonObject> {
  if (!ref.startsWith('measurement-'))
    throw new Error('Evidence requires a measurement reference');
  const measurement = await ctx.facts.read('measurements', ref);
  const call = await ctx.facts.read('calls', string(measurement.callId));
  if (
    measurement.experimentId !== ctx.experimentId ||
    measurement.ref !== ref ||
    (protocol && call.protocolDigest !== digest(protocol)) ||
    call.experimentId !== ctx.experimentId ||
    call.status !== 'succeeded' ||
    call.bindingId === '_official' ||
    object(call.output).measurementRef !== ref
  )
    throw new Error('Evidence source denied');
  const train = protocol?.splits.train ?? ctx[authority]?.training ?? training;
  const ids = strings(object(call.input).taskIds ?? []);
  if (!train || !ids.length || !ids.every((id) => train.includes(id)))
    throw new Error('Denied evidence from a protected split');
  return measurement;
}
function assertOwned(value: JsonValue, owned: Set<string>): void {
  if (
    typeof value === 'string' &&
    value.startsWith('artifact:') &&
    !owned.has(value)
  )
    throw new Error('Denied unowned artifact handle');
  if (value && typeof value === 'object')
    for (const child of Object.values(value)) assertOwned(child, owned);
}
export function workerServices(
  host: RuntimeContext,
  input: JsonValue,
  grant: PluginGrant,
  requested: PluginCapabilities,
  protocol?: EvaluationProtocol,
  config: JsonObject = {},
  owned = new Set<string>(),
  contract?: string,
) {
  // Observations are descriptive data. They cannot grant access to another handle.
  let references = input;
  if (contract === 'contract.proposer') {
    const { parent, evidenceRefs, sources } = object(input);
    references = [parent ?? null, evidenceRefs ?? [], sources ?? []];
  }
  return async (
    method: string,
    args: JsonValue[],
    callback?: (execution: JsonObject) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<JsonValue> => {
    const ctx = signal ? host.extend({ signal }) : host;
    ctx.signal.throwIfAborted();
    if (method === 'agentTool' && contract === 'contract.agent')
      return ctx.callAgentTool(string(args[0]), object(args[1]));
    if (method === 'putArtifact') {
      permits(grant, requested, 'recordMeasurement');
      // Check every edge before granting the new handle so nested indexes cannot
      // re-export a caller-supplied reference under a different access label.
      assertOwned(args[0]!, owned);
      const ref = await ctx.artifacts.putJson(args[0]);
      owned.add(ref);
      return ref;
    }
    if (method === 'readArtifact') {
      const ref = string(args[0]);
      if (!owned.has(ref)) throw new Error('Denied artifact handle');
      return ctx.artifacts.readJson(ref, 1048576);
    }
    permits(grant, requested, method);
    if (method === 'readEvidence') {
      const refs = strings(args[0]);
      if (
        !grant.evidence ||
        !refs.length ||
        !refs.every((ref) => containsRef(references, ref))
      )
        throw new Error('Denied evidence outside call inputs');
      if (ctx.bindingId === '_memory')
        throw new Error('Denied direct evidence access for Memory');
      for (const ref of refs) await assertTraining(ctx, ref, protocol);
      const options = object(args[1] ?? {});
      if (options.format !== undefined)
        throw new Error('Denied evidence file view');
      if (options.view !== undefined && options.view !== grant.evidence)
        throw new Error('Denied evidence view');
      const itemIds =
        options.itemIds === undefined
          ? undefined
          : strings(options.itemIds, 'readEvidence.itemIds');
      const projected = await ctx.readEvidence(refs, {
        view: grant.evidence,
        ...(itemIds && { itemIds }),
        ...(typeof options.maxBytes === 'number'
          ? { maxBytes: Math.min(60000, options.maxBytes) }
          : {}),
      });
      const receipt = {
        experimentId: ctx.experimentId,
        callId: ctx.callId,
        attempt: ctx.idempotencyKey,
        refs,
        view: grant.evidence,
        ...(itemIds && { itemIds }),
      };
      await ctx.facts.write('plugin-reads', digest(receipt), receipt);
      return projected;
    }
    if (method === 'applicationMetadata') return ctx.applicationMetadata();
    if (method === 'invoke' || method === 'invokeAgent') {
      const alias = string(args[0]);
      const authorized = Object.entries(requested.bindings ?? {}).some(
        ([key, contract]) =>
          config[key] === alias &&
          (contract === 'contract.agent') === (method === 'invokeAgent'),
      );
      if (!authorized || !grant.invoke.includes(alias))
        throw new Error('Denied undeclared invocation');
      if (method === 'invoke') return ctx.invoke(alias, args[1]!);
      const input = object(args[1]);
      if (input.tools || input.role || input.sessionId || input.capture)
        throw new Error('Denied additional Agent privileges');
      await mkdir(ctx.directory, { recursive: true });
      const staging = await mkdtemp(join(ctx.directory, 'agent-task-'));
      try {
        await writeFile(join(staging, projectMarker), '');
        const cwd = await publishAgentProject(
          staging,
          ctx.directory,
          ctx.artifacts,
        );
        const answer = await ctx.invokeAgent(alias, {
          message: string(input.message),
          cwd,
        });
        return { text: answer.text };
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
    if (method === 'proposeCandidate') {
      const request = object(args[0]);
      const parent = string(request.parentCandidateRef);
      if (request.action !== 'proposeCandidate' || !containsRef(input, parent))
        throw new Error('Denied proposal parent');
      const tree = parseFileTree(request.tree);
      const result = await oncePerEffect(ctx, method, args, async () => {
        const artifactRef = await ctx.artifacts.putJson(tree);
        const constraints = object(input).editConstraints;
        const base = {
          parentCandidateRef: parent,
          ...(constraints ? { editConstraints: constraints } : {}),
        };
        await ctx.application({ ...base, action: 'validate', artifactRef });
        const edit = await ctx.workspaces.create(artifactRef, parent);
        try {
          return await ctx.application({
            ...base,
            action: 'commit',
            editRef: edit.ref,
          });
        } finally {
          await ctx.workspaces.release(edit.ref);
        }
      });
      owned.add(string(object(result).candidateRef));
      return result;
    }
    if (method === 'recordMeasurement') {
      const data = object(args[0]);
      assertOwned(data, owned);
      if (
        !containsRef(input, string(data.candidateRef)) ||
        data.candidateRef !== object(input).candidateRef
      )
        throw new Error('Denied measurement subject');
      if (
        protocol &&
        !strings(object(input).taskIds).every((id) =>
          protocol.splits.train.includes(id),
        )
      )
        throw new Error('Denied protected assignment');
      return oncePerEffect(ctx, method, args, () =>
        ctx.recordMeasurement({
          ...data,
          experimentId: ctx.experimentId,
          callId: ctx.callId,
          evaluator: {
            pluginId: ctx.bindingId,
            implementationDigest: 'internal',
          },
        }),
      );
    }
    const ref = string(args[0]);
    if (!containsRef(references, ref))
      throw new Error('Denied reference outside invocation');
    if (method === 'readCandidate') {
      const candidate = await ctx.readCandidate(ref);
      owned.add(candidate.artifactRef);
      return { ...candidate };
    }
    if (method === 'readMeasurement') {
      await assertTraining(ctx, ref, protocol);
      return ctx.readMeasurement(ref);
    }
    if (method === 'withInstance' && callback)
      return ctx.withInstance(ref, string(args[1]), async (execution) => {
        await callback(execution);
        return null;
      });
    throw new Error('Unsupported plugin capability ' + method);
  };
}
const authority = Symbol('operation authority');
type Delegation = {
  grant: PluginGrant;
  path: string[];
  training?: readonly string[];
};
type Scoped = RuntimeContext & { [authority]?: Delegation };
export function trainingTasks(dataset: JsonValue | undefined): string[] {
  if (
    !dataset ||
    typeof dataset !== 'object' ||
    Array.isArray(dataset) ||
    !Array.isArray(dataset.trainTaskIds)
  )
    return [];
  const held = new Set(
    [
      dataset.validationTaskIds,
      dataset.testTaskIds,
      dataset.holdoutTaskIds,
    ].flatMap((ids) => (Array.isArray(ids) ? ids : [])),
  );
  return strings(dataset.trainTaskIds).filter((id) => !held.has(id));
}
export function applicationScope(ctx: Scoped): RuntimeContext {
  const parent = ctx[authority];
  if (!parent) return ctx;
  // The Application checks proposed changes and acquired resources against its
  // own initial candidate. These reads stay local to the Application call.
  const services: PluginGrant['services'] = [
    'readCandidate',
    'applicationMetadata',
  ];
  if (parent.grant.services.includes('proposeCandidate'))
    services.push('proposeCandidate');
  return ctx.extend({
    grantedServices: Object.freeze([...services]),
    [authority]: {
      grant: { services, invoke: [] },
      path: [...parent.path, '_application'],
    },
  });
}
export function callScope(
  ctx: Scoped,
  binding: string,
  grant: PluginGrant | undefined,
  requested?: PluginCapabilities,
  training?: readonly string[],
): RuntimeContext {
  const parent = ctx[authority];
  if (!grant && !parent) return ctx;
  if (parent?.path.includes(binding))
    throw new Error('Denied recursive invocation ' + binding);
  const child = grant ?? { services: [], invoke: [] };
  const effective: PluginGrant = {
    services: child.services.filter(
      (s) =>
        (!requested || requested.services.includes(s)) &&
        (!parent || parent.grant.services.includes(s)),
    ),
    invoke: child.invoke.filter(
      (id) => !parent || parent.grant.invoke.includes(id),
    ),
  };
  if (child.evidence && (!parent || parent.grant.evidence)) {
    const levels = ['training-summary', 'training', 'execution'] as const;
    effective.evidence = parent
      ? levels[
          Math.min(
            levels.indexOf(child.evidence),
            levels.indexOf(parent.grant.evidence!),
          )
        ]
      : child.evidence;
  }
  return ctx.extend({
    grantedServices: Object.freeze([...effective.services]),
    [authority]: {
      grant: effective,
      path: [...(parent?.path ?? []), binding],
      training: parent?.training ?? training,
    },
  });
}
export function requireService(
  ctx: Scoped,
  service: PluginGrant['services'][number],
  target?: string,
): PluginGrant | undefined {
  const scope = ctx[authority];
  if (!scope) return;
  const { grant, path } = scope;
  if (
    !grant.services.includes(service) ||
    (target !== undefined &&
      (!grant.invoke.includes(target) ||
        target.startsWith('_') ||
        path.includes(target)))
  )
    throw new Error('Denied ' + service + ' for ' + ctx.bindingId);
  return grant;
}
