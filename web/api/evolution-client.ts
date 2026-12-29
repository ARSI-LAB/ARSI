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

export function completedEvolution(
  record: Pick<EvolutionRecord, 'kind' | 'status' | 'inProgress'>,
): boolean {
  return (
    record.kind !== 'initial' &&
    !record.inProgress &&
    ['activated', 'updated', 'no-change', 'rejected', 'superseded'].includes(
      record.status,
    )
  );
}

export interface EvolutionRecord {
  plugins?: {
    binding: string;
    implementation: string;
    artifactDigest: string;
    loaded: boolean;
    observedUse: string;
    calls: number;
    repair: string | null;
  }[];
  library?: string | null;
  trigger?: string | null;
  warnings?: string[];
  results?: {
    origin: string;
    callId: string;
    status: string;
    reason: string;
  }[];
  id: string;
  evolutionId: string | null;
  triggerOn: string | null;
  triggerCount: number | null;
  triggerEvery: number | null;
  hasConfiguration: boolean;
  hasResources: boolean;
  readOnly: boolean;
  binding: string | null;
  bindings: string[];
  changedBindings: string[];
  firstCalls: { bindingId: string; callId: string; path: string | null }[];
  depth: number;
  kind: string;
  parentRef: string | null;
  resourceRef: string | null;
  parentArtifactRef: string | null;
  callId: string | null;
  reason: string | null;
  status: string;
  inProgress: boolean;
  path: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  authority: string | null;
  grants: string[];
  evidenceView: string | null;
  evidenceViewRef: string | null;
  hasStrategy: boolean;
  strategyVersion?: string;
  configChanges: {
    binding: string;
    pointer: string;
    before: string;
    after: string;
  }[];
  snapshotMissing: boolean;
  restoredFrom: string | null;
  strategyChanges: {
    path: string;
    action: string;
    before: string | null;
    after: string | null;
  }[];
  continuation: {
    path: string;
    preserved: string[];
    skipped: string[];
    nextStep: string | null;
    active: string | null;
  }[];
  executions: {
    callId: string;
    attemptId: string;
    path: string | null;
    status: string;
    bindingId: string;
    delivered: boolean;
    used: string[];
    revisionRef: string | null;
    inputCandidate: string | null;
    outputCandidate: string | null;
    measurement: string | null;
    configDigest: string | null;
  }[];
}
export interface ApplicationPreview {
  applicationAllowed: boolean;
  restrictions: string[];
  destinations: string[];
  changes: { action: string; path: string; kind: string }[];
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid evolution response');
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string')
    throw new Error('Invalid evolution response field');
  return value;
}
function optional(value: unknown): string | null {
  return value == null ? null : text(value);
}
function positive(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new Error('Invalid evolution trigger count');
  return value;
}
export function parseEvolution(raw: unknown): EvolutionRecord[] {
  if (!Array.isArray(raw)) throw new Error('Invalid evolution records');
  return raw.map((value) => {
    const item = record(value);
    return {
      id: text(item.id),
      ...(Array.isArray(item.plugins)
        ? {
            plugins: item.plugins.map((raw) => {
              const p = record(raw);
              return {
                binding: text(p.binding),
                implementation: text(p.implementation),
                artifactDigest: text(p.artifactDigest),
                loaded: p.loaded === true,
                observedUse:
                  p.observedUse === 'confirmed' ? 'confirmed' : 'unknown',
                calls: Array.isArray(p.attempts) ? p.attempts.length : 0,
                repair: optional(p.repair),
              };
            }),
          }
        : {}),
      evolutionId: optional(item.evolutionId),
      triggerOn: optional(item.triggerOn),
      triggerCount: positive(item.triggerCount),
      triggerEvery: positive(item.triggerEvery),
      hasConfiguration: item.hasConfiguration === true,
      hasResources: item.hasResources !== false,
      readOnly: item.readOnly === true,
      ...(item.library
        ? {
            library: text(item.library),
            trigger: optional(item.trigger),
            warnings: Array.isArray(item.warnings)
              ? item.warnings.map(text)
              : [],
            results: Array.isArray(item.results)
              ? item.results.map((value) => {
                  const result = record(value);
                  return {
                    origin: text(result.origin),
                    callId: text(result.callId),
                    status: text(result.status),
                    reason: text(result.reason),
                  };
                })
              : [],
          }
        : {}),
      binding: optional(item.binding),
      bindings: Array.isArray(item.bindings) ? item.bindings.map(text) : [],
      changedBindings: Array.isArray(item.changedBindings)
        ? item.changedBindings.map(text)
        : [],
      firstCalls: Array.isArray(item.firstCalls)
        ? item.firstCalls.map((value) => {
            const call = record(value);
            return {
              bindingId: text(call.bindingId),
              callId: text(call.callId),
              path: optional(call.path),
            };
          })
        : [],
      depth: typeof item.depth === 'number' ? item.depth : 0,
      kind: text(item.kind),
      parentRef: optional(item.parentRef),
      resourceRef: optional(item.resourceRef),
      parentArtifactRef: optional(item.parentArtifactRef),
      callId: optional(item.callId),
      reason: optional(item.reason),
      status: text(item.status),
      inProgress: item.inProgress === true,
      path: optional(item.path),
      startedAt: optional(item.startedAt),
      finishedAt: optional(item.finishedAt),
      authority: optional(item.authority),
      grants: Array.isArray(item.grants) ? item.grants.map(text) : [],
      evidenceView: optional(item.evidenceView),
      evidenceViewRef: optional(item.evidenceViewRef),
      hasStrategy: item.hasStrategy === true,
      ...(item.strategyVersion !== undefined
        ? { strategyVersion: text(item.strategyVersion) }
        : {}),
      configChanges: Array.isArray(item.configChanges)
        ? item.configChanges.map((value) => {
            const change = record(value);
            return {
              binding: text(change.binding),
              pointer: text(change.pointer),
              before: JSON.stringify(change.before) ?? 'absent',
              after: JSON.stringify(change.after) ?? 'absent',
            };
          })
        : [],
      snapshotMissing: item.snapshotMissing === true,
      restoredFrom: optional(item.restoredFrom),
      strategyChanges: Array.isArray(item.strategyChanges)
        ? item.strategyChanges.map((value) => {
            const change = record(value);
            return {
              path: text(change.path),
              action: text(change.action),
              before: optional(change.before),
              after: optional(change.after),
            };
          })
        : [],
      continuation: Array.isArray(item.continuation)
        ? item.continuation.map((value) => {
            const scope = record(value);
            return {
              path: text(scope.path),
              nextStep: optional(scope.nextStep),
              active: optional(scope.active),
              preserved: Array.isArray(scope.preserved)
                ? scope.preserved.map(text)
                : [],
              skipped: Array.isArray(scope.skipped)
                ? scope.skipped.map(text)
                : [],
            };
          })
        : [],
      executions: Array.isArray(item.executions)
        ? item.executions.map((value) => {
            const visit = record(value);
            return {
              callId: text(visit.callId),
              attemptId: text(visit.attemptId),
              bindingId: text(visit.bindingId),
              path: optional(visit.path),
              status: text(visit.status),
              revisionRef: optional(visit.revisionRef),
              delivered: visit.delivered === true,
              used: Array.isArray(visit.used) ? visit.used.map(text) : [],
              inputCandidate: optional(visit.inputCandidate),
              outputCandidate: optional(visit.outputCandidate),
              measurement: optional(visit.measurement),
              configDigest: optional(visit.configDigest),
            };
          })
        : [],
    };
  });
}
export function parseApplication(raw: unknown): ApplicationPreview {
  const item = record(raw);
  if (
    typeof item.applicationAllowed !== 'boolean' ||
    !Array.isArray(item.restrictions) ||
    !Array.isArray(item.changes)
  )
    throw new Error('Invalid application preview');
  return {
    applicationAllowed: item.applicationAllowed,
    restrictions: item.restrictions.map(text),
    destinations: Array.isArray(item.destinations)
      ? item.destinations.map((entry) => text(record(entry).path))
      : [],
    changes: item.changes.map((value) => {
      const change = record(value);
      return {
        action: text(change.action),
        path: text(change.path),
        kind: optional(change.kind) ?? 'file',
      };
    }),
  };
}
/** Never retry a write automatically: a lost response may follow a completed application. */
export async function applySnapshot(
  id: string,
  collection: 'memories' | 'revisions',
  ref: string,
  to?: string,
): Promise<'applied' | 'unchanged'> {
  const response = await fetch(
    `api/experiments/${encodeURIComponent(id)}/${collection}/${encodeURIComponent(ref)}/apply`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(120000),
      ...(to
        ? {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ targetDir: to }),
          }
        : {}),
    },
  );
  const data = record(await response.json());
  if (!response.ok)
    throw new Error(
      typeof data.error === 'string' ? data.error : 'Application failed',
    );
  if (data.status !== 'applied' && data.status !== 'unchanged')
    throw new Error(
      'Unknown application outcome. Refresh the preview before retrying.',
    );
  return data.status;
}
