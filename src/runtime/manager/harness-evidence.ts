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

import { join } from 'node:path';
import type {
  RuntimeContext,
  JsonObject,
  JsonValue,
  EvaluationProtocol,
} from '../../contracts/index.js';
import type { HarnessEvidenceRequest } from '../../contracts/runtime/services.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { requireService, trainingTasks } from './capabilities.js';
import { editEvidenceRefs } from '../../plugins/shared/agent-editing/index.js';
import {
  harnessIndexId,
  parseHarnessIndex,
} from '../../plugins/shared/evaluator-adapter/evidence-index.js';
import {
  evidenceSdk,
  type EvidenceApi,
} from '../../plugins/shared/evaluator-adapter/evidence-sdk.js';
import {
  createEvidenceSource,
  type EvidenceBinding,
  type EvidenceSource,
} from '../../plugins/shared/evaluator-adapter/evidence-source.js';
import { compactEvidence } from '../services/facts/harness-summary.js';
import { attachEvidenceReader } from '../services/agent-execution/evidence-tool.js';

export interface HarnessScope {
  policy: string;
  config: JsonObject;
  protocol?: EvaluationProtocol;
  agent?: string;
  resourceOnly?: boolean;
}
function deny(): never {
  throw new Error('Denied Harness evidence outside the authorized proposal');
}
function allowed(
  scope: HarnessScope,
  ids: string[],
  selected: string[],
): boolean {
  if (!selected.length || new Set(selected).size !== selected.length)
    return false;
  const dataset = object(scope.config.dataset ?? {});
  const protectedIds = new Set(
    ['validationTaskIds', 'testTaskIds', 'holdoutTaskIds'].flatMap((k) =>
      strings(dataset[k] ?? []),
    ),
  );
  for (const id of [
    ...(scope.protocol?.splits.validation ?? []),
    ...(scope.protocol?.splits.test ?? []),
  ])
    protectedIds.add(id);
  const train = scope.protocol?.splits.train;
  const tasks =
    train ??
    (scope.policy === 'policy.greedy'
      ? strings(scope.config.unitIds ?? [])
      : scope.policy === 'policy.harness2'
        ? strings(dataset.taskIds ?? [])
        : trainingTasks(dataset));
  const set = new Set(tasks);
  // A deterministic Greedy slice is locked by the successful evaluator receipt.
  if (!ids.length)
    return (
      !train &&
      scope.policy === 'policy.greedy' &&
      !tasks.length &&
      !protectedIds.size
    );
  return (
    ids.length === selected.length &&
    ids.every((id) => set.has(id) && !protectedIds.has(id)) &&
    digest([...ids].sort()) === digest([...selected].sort())
  );
}

function segment(value: JsonValue | undefined): string {
  if (typeof value !== 'string' || !/^[\w-][\w.-]*$/u.test(value)) deny();
  return value;
}

interface Owner {
  candidate: string;
  sourceIndex?: number;
}

// The editor numbers only source directories. The parent has its own capture
// root. Resolve probe roles from the evaluator receipt, never the array order.
function bindingFor(
  input: JsonObject,
  owner: Owner,
  policy: string,
  call: JsonObject,
): EvidenceBinding {
  if (owner.sourceIndex === undefined)
    return {
      role: 'Base',
      path: input.maxCandidates === undefined ? 'candidate/' : 'candidates/',
    };
  const step =
    policy === 'policy.harness2' && typeof call.path === 'string'
      ? call.path.split('/').at(-1)
      : undefined;
  return {
    path: `sources/${owner.sourceIndex}/`,
    role:
      step === 'execute_inv'
        ? 'INV'
        : step === 'execute_dom'
          ? 'DOM'
          : 'source',
  };
}

async function ownedReferences(
  ctx: RuntimeContext,
  input: JsonObject,
): Promise<Map<string, Owner>> {
  const authorized = new Map<string, Owner>();
  const owners = new Map<string, Owner>();
  const sources = Array.isArray(input.sources) ? input.sources : [];
  const parentRefs = new Set(strings(input.evidenceRefs ?? []));
  for (const [sourceIndex, raw] of sources.entries()) {
    const source = object(raw);
    if (typeof source.measurementRef !== 'string') continue;
    const ref = source.measurementRef;
    const candidate = string(source.candidateRef);
    if (owners.has(ref) || parentRefs.has(ref)) deny();
    owners.set(ref, { candidate, sourceIndex });
  }
  for (const ref of editEvidenceRefs(input)) {
    const owner = owners.get(ref) ?? { candidate: string(input.parent) };
    let refs = [ref];
    if (ref.startsWith('evidence-')) {
      const wrapper = await ctx.facts.read('evidence-views', ref);
      if (
        wrapper.experimentId !== ctx.experimentId ||
        wrapper.view === 'evolution-observations/v1'
      )
        deny();
      refs = strings(wrapper.measurementRefs);
    }
    for (const id of refs) {
      const prior = authorized.get(id);
      if (
        !id.startsWith('measurement-') ||
        (prior &&
          (prior.candidate !== owner.candidate ||
            prior.sourceIndex !== owner.sourceIndex))
      )
        deny();
      authorized.set(id, owner);
    }
  }
  return authorized;
}

// Rebuild the authorization from immutable host records, never from model arguments.
export async function prepareHarnessEvidence(
  ctx: RuntimeContext,
  request: HarnessEvidenceRequest,
  scope: HarnessScope,
  sdk: EvidenceApi | undefined = evidenceSdk(),
): Promise<{ summary: JsonObject; context: RuntimeContext } | undefined> {
  if (!sdk || ctx.pluginResources || ctx.grantedServices) return;
  if (
    !scope.protocol &&
    ![
      'policy.greedy',
      'policy.gepa',
      'policy.wikiskill',
      'policy.harness2',
    ].includes(scope.policy)
  )
    return;
  const receipt = await ctx.facts.read('calls', ctx.callId);
  if (
    receipt.pluginId !== 'proposer.agent' ||
    receipt.status !== 'running' ||
    receipt.experimentId !== ctx.experimentId ||
    receipt.bindingId !== ctx.bindingId ||
    (scope.policy === 'policy.harness2' && request.view !== 'execution')
  )
    deny();
  const sources: EvidenceSource[] = [];
  const input = object(receipt.input);
  const references = await ownedReferences(ctx, input);
  const composition =
    request.view === 'execution' &&
    !request.textOnly &&
    Array.isArray(input.sources) &&
    input.sources.length > 0;
  if (!references.size) return;
  const grant = requireService(ctx, 'readEvidence');
  if (grant && grant.evidence !== request.view) deny();
  const query =
    request.mode === 'query' &&
    !request.textOnly &&
    ['agent.pi', 'agent.codex'].includes(scope.agent ?? '');
  let legacy = false;
  for (const [ref, owner] of references) {
    const { candidate } = owner;
    const m = await ctx.readMeasurement(ref);
    if (object(m.evaluator).pluginId !== 'evaluator.agentbench') return;
    if (
      m.ref !== ref ||
      m.experimentId !== ctx.experimentId ||
      m.candidateRef !== candidate ||
      m.status !== 'succeeded'
    )
      deny();
    const callId = segment(m.callId);
    const call = await ctx.facts.read('calls', callId);
    if (
      call.experimentId !== ctx.experimentId ||
      call.status !== 'succeeded' ||
      call.pluginId !== 'evaluator.agentbench' ||
      call.bindingId === '_official' ||
      object(call.output).measurementRef !== ref ||
      object(call.input).candidateRef !== candidate ||
      (scope.protocol && call.protocolDigest !== digest(scope.protocol))
    )
      deny();
    const ids = strings(object(call.input).taskIds);
    const ext = Array.isArray(m.extensions)
      ? m.extensions
          .map((v) => object(v))
          .find((e) => e.schemaId === harnessIndexId)
      : undefined;
    const profile = object(
      await ctx.artifacts.readJson(string(object(m.profile).artifactRef)),
    );
    const actual = strings(profile.actualTaskIds);
    if (!allowed(scope, ids, actual)) deny();
    if (!ext) {
      legacy = true;
      continue;
    }
    const index = parseHarnessIndex(
      await ctx.artifacts.readJson(string(ext.artifactRef)),
      ext,
    );
    if (
      index.candidateRef !== candidate ||
      index.runId !== object(profile.run).runId ||
      digest([...actual].sort()) !== digest(index.items.map((i) => i.id).sort())
    )
      deny();
    const root = join(
      ctx.dataDirectory,
      'experiments',
      segment(ctx.experimentId),
      'traces',
      callId,
      ...(call.attemptId ? ['attempts', segment(call.attemptId)] : []),
    );
    sources.push(
      createEvidenceSource(sdk, root, index, request.view, ctx.signal, m, ref, {
        query,
        focus: request.focus,
        comparable: scope.resourceOnly === true && references.size > 1,
        ...(composition && {
          binding: bindingFor(input, owner, scope.policy, call),
        }),
      }),
    );
  }
  if (legacy || !sources.length) return;
  const budget = Math.min(ctx.scope?.limits.evidenceBytes ?? 60000, 60000);
  const summary = await compactEvidence(sources, request, budget);
  const context =
    query && sources.some((source) => source.available())
      ? attachEvidenceReader(ctx, request, sources, summary, budget)
      : ctx;
  return { summary, context };
}
