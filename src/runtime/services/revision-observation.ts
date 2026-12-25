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

import type {
  ArtifactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { parseFileTree } from '../../contracts/models/file-tree.js';
import {
  digest,
  object,
  string,
  strings,
  unknownKeys,
} from '../../shared/json.js';
import { secretField } from '../../shared/secrets.js';
import { attemptKey, candidateLinks } from '../storage/history.js';
import { parameterPath } from '../evolution/parameters.js';
import { assignPointer, parseCoveringRoots } from '../evolution/resources.js';

export function executionTrace(call: JsonObject): JsonObject {
  const input = candidateLinks(call.input),
    output = call.outputLinks
      ? object(call.outputLinks)
      : candidateLinks(call.output);
  const ref = (value: JsonValue | undefined) =>
    typeof value === 'string' &&
    /^(candidate|measurement)-[0-9a-f]{32,64}$/.test(value)
      ? value
      : null;
  return {
    bindingId: string(call.bindingId),
    callId: string(call.callId),
    attemptId: attemptKey(call),
    path: call.path ?? null,
    status: call.status ?? 'unknown',
    revisionRef: call.revisionRef ?? null,
    delivered: call.revisionDelivered === true,
    used: strings(call.usedRevisionFields ?? []),
    inputCandidate: ref(input.candidateRef),
    outputCandidate: ref(output.candidateRef),
    measurement: ref(output.measurementRef),
    configDigest: call.bindingConfigDigest ?? null,
  };
}

/** Overlay a historical strategy only after checking the definition lock and experiment owner. */
export async function historicalSource(
  source: {
    policy: JsonObject;
    recipe: JsonObject;
    reflection: JsonValue | null;
    definitionDigest: string;
  },
  revision: JsonObject,
  artifacts: Pick<ArtifactStore, 'readJson'>,
): Promise<void> {
  const strategy = object(revision.strategy);
  const body = object(strategy.body);
  unknownKeys(
    body,
    ['steps', 'state', 'state_schema', 'output'],
    'Policy body',
  );
  source.policy = { ...source.policy, ...body };
  source.definitionDigest = digest([
    source.definitionDigest,
    revision.ref,
    strategy,
    revision.resourceRef,
  ]);
  if (source.reflection && object(strategy.triggers).reflection)
    source.reflection = {
      ...object(source.reflection),
      trigger: object(strategy.triggers).reflection!,
    };
  const bindings = object(source.recipe.bindings);
  const tree = parseFileTree(
    await artifacts.readJson(string(revision.resourceRef)),
  );
  for (const [name, raw] of Object.entries(
    object(revision.targetRules ?? {}),
  )) {
    const rules = object(raw);
    const fields = [
      ...Object.keys(object(rules.parameters ?? {})),
      ...strings(rules.config ?? []),
    ];
    if (!fields.length) continue;
    const file = tree.files.find((f) => f.path === parameterPath(name));
    if (!file) throw new Error('Missing configuration snapshot');
    const values = object(
      JSON.parse(Buffer.from(file.base64, 'base64').toString('utf8')),
    );
    for (const pointer of fields) {
      if (secretField.test(pointer)) continue;
      assignPointer(
        object(object(bindings[name]).config),
        pointer,
        values[pointer],
      );
    }
  }
  for (const root of parseCoveringRoots(revision.sourceRoots ?? []))
    for (const member of root.members)
      assignPointer(
        object(object(bindings[member.binding]).config),
        member.pointer,
        '[revision resource]',
      );
}

function leaves(value: JsonValue | undefined): string[] {
  if (typeof value === 'string') return value.length >= 8 ? [value] : [];
  if (!value || typeof value !== 'object') return [];
  return Object.values(value).flatMap(leaves);
}
/** Evidence requires an admitted data-flow edge and a value present in the consumer request. */
export function pluginEvidence(
  snapshot: JsonObject,
  calls: JsonObject[],
  loads: JsonObject[],
  repairs: JsonObject[],
): JsonObject[] {
  const entries = object(object(snapshot.transition ?? {}).plugins ?? {});
  return Object.entries(entries).map(([binding, raw]) => {
    const entry = object(raw);
    const digest = string(entry.digest);
    const matching = calls.filter(
      (c) =>
        c.pluginArtifactDigest === digest &&
        c.policyRevisionRef === snapshot.ref &&
        c.experimentId === snapshot.experimentId &&
        c.bindingId === (binding === 'memory' ? '_memory' : binding),
    );
    const loaded = loads.some(
      (l) =>
        l.binding === binding &&
        l.digest === digest &&
        l.experimentId === snapshot.experimentId,
    );
    const attempts = matching.map((c) => {
      const echoed = new Set(leaves(c.input));
      // Ignore pass-through values and ordinary receipt fields shared by unrelated calls.
      const output =
        c.output && typeof c.output === 'object' && !Array.isArray(c.output)
          ? Object.fromEntries(
              Object.entries(c.output).filter(
                ([key]) => !['status', 'schemaVersion'].includes(key),
              ),
            )
          : c.output;
      const values = new Set(leaves(output).filter((v) => !echoed.has(v)));
      const consumer =
        c.status === 'succeeded' && loaded
          ? calls.find(
              (d) =>
                d.experimentId === c.experimentId &&
                d.status === 'succeeded' &&
                d.callId !== c.callId &&
                typeof c.finishedAt === 'string' &&
                typeof d.startedAt === 'string' &&
                Date.parse(d.startedAt) >= Date.parse(c.finishedAt) &&
                typeof c.path === 'string' &&
                strings(d.policySources ?? []).includes(c.path) &&
                leaves(d.input).some((value) => values.has(value)),
            )
          : undefined;
      return {
        ...executionTrace(c),
        consumerCallId: consumer?.callId ?? null,
        consumerPath: consumer?.path ?? null,
        consumerAttemptId: consumer ? attemptKey(consumer) : null,
        repairId: c.repairId ?? null,
      };
    });
    const repair = repairs.find(
      (r) => r.revision === snapshot.ref && r.binding === binding,
    );
    return {
      binding,
      implementation: string(entry.plugin),
      action: entry.action!,
      artifactDigest: digest,
      contract: string(object(entry.contract).id),
      built: true,
      loaded,
      attempts,
      observedUse: attempts.some((a) => a.consumerCallId !== null)
        ? 'confirmed'
        : 'unknown',
      repair: repair?.status ?? null,
    };
  });
}
