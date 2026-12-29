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

import { strategyChanges } from '../evolution/strategy-diff.js';
import { executionTrace, pluginEvidence } from './revision-observation.js';
import {
  ExperimentReader,
  compareCalls,
  recordedLineage,
  publishedMeasurement,
  snapshotLineage,
  type Lineage,
} from '../storage/experiment-reader.js';
import type {
  ObservationStore,
  JournalReader,
} from '../storage/experiments.js';
import { candidateLinks, attemptKey } from '../storage/history.js';
import {
  readAisbenchReports,
  type ReportArtifacts,
} from './aisbench-observation.js';
import type {
  AisbenchObservation,
  AisbenchSection,
  NativeDataTable,
} from '../../contracts/aisbench-observation.js';
import {
  readAgentRecords,
  readAgentPayload,
  streamAgentPayload,
} from '../storage/agent-records.js';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import type {
  CallTrace,
  CallInstructions,
  ObservationSource,
} from '../../contracts/observation.js';
import type {
  FactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import {
  callSummaryPageLimit,
  callTracePageLimit,
} from '../../shared/observation/pagination.js';
import type {
  Page,
  ExperimentSummary,
  ExperimentUpdates,
  ExperimentPage,
  ExperimentOverview,
  AttemptSummary,
  CallSummary,
  CallDetail,
  CandidateSummary,
  MeasurementSummary,
  MetricObservation,
  MetricRecord,
  JsonPreview,
  ExperimentDetails,
  ResultReference,
  ArtifactPreview,
} from '../../contracts/observation.js';
import { object, string } from '../../shared/json.js';
import {
  collectSecrets,
  payloadSecrets,
  redactText,
  secretField,
  secretValues,
} from '../../shared/secrets.js';
import { validate } from '../../shared/schema.js';
import { measurementItemsSchema } from '../../contracts/models/measurement.js';
import { parseFileTree } from '../../contracts/models/file-tree.js';
import { readWatchdog } from '../watchdog/records.js';
import { safeId } from '../storage/index.js';
import type { PolicyStructure } from '../../shared/observation/policy-structure.js';
import {
  queryPolicyStructure,
  strategyCheckpoint,
  strategyReview,
} from './policy-structure-query.js';
import { isExecutionActive } from '../manager/execution-lock.js';
import { revisionParameterPaths } from '../evolution/parameters.js';
import { isEvolutionInProgress, revisionDepths } from '../evolution/records.js';

function restrictedFile(path: string): boolean {
  return /(^|\/)(\.env(?:\..*)?|\.npmrc|\.?netrc|credentials(?:\.json|\.ya?ml|\.toml)?|secrets?\.(?:json|ya?ml|toml)|id_(?:rsa|ed25519|ecdsa|dsa)|private[-_]?key(?:\.pem|\.key)?|[^/]+\.(?:p12|pfx))$/i.test(
    path,
  );
}

/** Traverse recorded JSON without interpreting Policy-specific keys or exposing secret fields. */
function recordedStrings(
  value: JsonValue,
  path: string,
  visit: (value: string, path: string) => void,
): void {
  if (typeof value === 'string') visit(value, path);
  else if (Array.isArray(value))
    value.forEach((child, index) =>
      recordedStrings(child, `${path}/${index}`, visit),
    );
  else if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value))
      if (!secretField.test(key))
        recordedStrings(
          child,
          `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`,
          visit,
        );
}
function optionalText(value: JsonValue | undefined): string | null {
  return typeof value === 'string' ? value : null;
}
function experimentPolicyRef(record: JsonObject): string | null {
  const policy = record.recipe ? object(record.recipe).policy : undefined;
  // Existing experiment snapshots use ref; current Recipes use id.
  return policy ? optionalText(object(policy).id ?? object(policy).ref) : null;
}
function numbers(value: JsonValue | undefined): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === 'number' && Number.isFinite(entry[1]),
    ),
  );
}
function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
async function projectRows<T>(
  label: string,
  refs: string[],
  read: (ref: string) => Promise<T>,
): Promise<{ rows: T[]; error?: string }> {
  const results = await Promise.allSettled(refs.map(read));
  const rows: T[] = [];
  const errors: string[] = [];
  for (const [i, result] of results.entries()) {
    if (result.status === 'rejected') {
      const reason: unknown = result.reason;
      const artifact =
        reason instanceof Error &&
        'path' in reason &&
        typeof reason.path === 'string' &&
        missing(reason)
          ? /([a-f0-9]{64})\.json$/.exec(reason.path)?.[1]
          : undefined;
      errors.push(
        artifact
          ? label + ' ' + refs[i] + ' is missing artifact:' + artifact
          : 'Cannot load ' +
              label +
              ' ' +
              refs[i] +
              '. Check the record and its artifacts.',
      );
    } else rows.push(result.value);
  }
  return errors.length ? { rows, error: errors.join('\n') } : { rows };
}
function page<T>(
  items: T[],
  offset: number,
  limit: number,
  maximum = 100,
): Page<T> {
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > maximum
  )
    throw new Error('Invalid observation page');
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    nextOffset: offset + limit < items.length ? offset + limit : null,
  };
}

/** A saved business record supersedes its earlier startup observation. */
export async function includeWatchdogStartups(
  facts: Pick<FactStore, 'list'>,
  experiments: JsonObject[],
): Promise<JsonObject[]> {
  const recorded = new Set(experiments.map((record) => record.id));
  const startups = await facts.list('watchdog-startups');
  return [
    ...experiments,
    ...startups.filter((record) => !recorded.has(record.id)),
  ];
}

/** Reads recorded facts without interpreting Policy outputs. */
function officialScores(
  source: JsonObject,
): NonNullable<ExperimentOverview['official']> {
  const { status, candidateRef, score, testScore } = source;
  if (status !== 'succeeded' && status !== 'failed' && status !== 'not-run')
    throw new Error('Invalid acceptance status');
  return {
    status,
    ...(typeof candidateRef === 'string' ? { candidateRef } : {}),
    ...(typeof score === 'number' ? { score } : {}),
    ...(typeof testScore === 'number' ? { testScore } : {}),
  };
}
export class ObservationQueries {
  private readonly artifactsFor: (id: string) => ReportArtifacts;
  constructor(
    private readonly facts: ObservationStore,
    artifacts: ReportArtifacts | ((id: string) => ReportArtifacts),
    private readonly directory?: string,
  ) {
    this.artifactsFor =
      typeof artifacts === 'function' ? artifacts : () => artifacts;
  }

  private records(id: string) {
    return new ExperimentReader(this.facts, id);
  }
  private readonly identities = new WeakMap<object, symbol>();
  private identity(value: object): symbol {
    const key = this.identities.get(value) ?? Symbol();
    this.identities.set(value, key);
    return key;
  }
  /** Replacing a journal changes its generation. Only experiment events replace its header. */
  async revision(id: string): Promise<{
    generation: symbol;
    experiment: symbol | null;
    seq: number;
  } | null> {
    const journal = this.records(id).journal;
    if (!journal) return null;
    const index = await journal.index();
    return {
      generation: this.identity(index),
      experiment: index.experiment ? this.identity(index.experiment) : null,
      seq: index.head.committedSeq,
    };
  }
  async configuration(id: string): Promise<JsonValue | null> {
    const record = await this.experiment(id);
    return record.recipe
      ? this.clean(
          record.recipe,
          payloadSecrets(record.recipe, await this.secrets(id)),
          true,
        )
      : null;
  }
  source(): ObservationSource {
    return { directory: this.directory ? resolve(this.directory) : null };
  }

  /** Query persisted Strategy facts without loading any experiment code. */
  async policyStructure(
    id: string,
    revisionRef?: string,
  ): Promise<PolicyStructure> {
    await this.experiment(id);
    const secrets = await this.secrets(id);
    return queryPolicyStructure(this.records(id), secrets, revisionRef);
  }

  private async experiment(id: string, full = false): Promise<JsonObject> {
    try {
      return await this.records(id).overview(full);
    } catch (error) {
      if (!missing(error)) throw error;
      return this.records(id).read('watchdog-startups', safeId(id));
    }
  }
  private async secrets(id: string): Promise<string[]> {
    const values = new Set(secretValues());
    collectSecrets(await this.experiment(id), values);
    let definition: JsonObject;
    try {
      definition = await this.records(id).read('definitions', id);
    } catch (error) {
      if (missing(error)) return [...values];
      throw error;
    }
    collectSecrets(definition, values);
    const visited = new Set<string>();
    for (;;) {
      const retry = object(definition.retry ?? {});
      const ref = retry.previousDefinition;
      if (typeof ref !== 'string' || visited.has(ref)) break;
      visited.add(ref);
      definition = await this.records(id).read('definition-attempts', ref);
      collectSecrets(definition, values);
    }
    return [...values].sort((a, b) => b.length - a.length);
  }
  private clean(
    value: JsonValue,
    secrets: string[],
    redactKeys = false,
  ): JsonValue {
    if (typeof value === 'string') return redactText(value, secrets);
    if (Array.isArray(value))
      return value.map((item) => this.clean(item, secrets, redactKeys));
    if (value && typeof value === 'object') {
      const keys = new Set<string>();
      return Object.fromEntries(
        Object.entries(value).map(([key, item], index) => {
          let label = redactKeys ? redactText(key, secrets) : key;
          while (keys.has(label)) label += ` (${index})`;
          keys.add(label);
          return [
            label,
            secretField.test(key)
              ? '[REDACTED]'
              : this.clean(item, secrets, redactKeys),
          ];
        }),
      );
    }
    return value;
  }
  private preview(
    value: JsonValue | undefined,
    secrets: string[],
  ): JsonPreview | null {
    if (value === undefined) return null;
    secrets = payloadSecrets(value, secrets);
    return this.previewClean(this.clean(value, secrets, true));
  }
  private previewClean(value: JsonValue): JsonPreview {
    const text = JSON.stringify(value, null, 2);
    return { text: text.slice(0, 32768), truncated: text.length > 32768 };
  }
  private async hasArtifactRef(id: string, ref: string): Promise<boolean> {
    if (!/^artifact:[a-f0-9]{64}$/.test(ref)) return false;
    const containsRef = (value: JsonValue | undefined): boolean => {
      if (value === undefined) return false;
      let found = false;
      recordedStrings(value, '', (text) => {
        if (text === ref) found = true;
      });
      return found;
    };
    // A damaged result cannot establish ownership, but other direct links still can.
    try {
      const experiment = await this.experiment(id, true);
      if (containsRef(experiment.output)) return true;
    } catch {
      await this.experiment(id);
    }
    for (const kind of [
      'candidates',
      'revisions',
      'memory-revisions',
      'measurements',
      'evolution-runs',
      'calls',
    ] as const)
      for await (const entry of this.scanOwned(kind, id)) {
        if (kind === 'candidates' && containsRef(entry.artifactRef))
          return true;
        if (kind === 'revisions' && containsRef(entry.resourceRef)) return true;
        if (
          kind === 'memory-revisions' &&
          (containsRef(entry.artifactRef) || containsRef(entry.changeRef))
        )
          return true;
        if (
          kind === 'calls' &&
          (containsRef(entry.output) || containsRef(entry.evidenceRef))
        )
          return true;
        if (
          (kind === 'measurements' || kind === 'evolution-runs') &&
          containsRef(entry)
        )
          return true;
      }
    return false;
  }

  /** Compact runtime evolution records; file contents use the existing bounded artifact projection. */
  private async evolutionPaths(id: string): Promise<Map<string, string>> {
    const paths = new Map<string, string>();
    const runs = this.records(id).compact('evolution-runs');
    for await (const run of runs) {
      if (typeof run.triggerPath !== 'string') continue;
      if (typeof run.callId === 'string')
        paths.set(run.callId, run.triggerPath);
      paths.set(`evolution/${run.evolutionId}`, run.triggerPath);
    }
    return paths;
  }

  private async revisionSnapshots(id: string): Promise<JsonObject[]> {
    const journal = this.records(id).journal;
    if (!journal) return this.owned('revisions', id);
    const index = await journal.index();
    const snapshots: JsonObject[] = [];
    for (const ref of index.objects.get('revisions')?.keys() ?? []) {
      try {
        snapshots.push(await journal.published(index, 'revisions', ref));
      } catch (error) {
        if (
          !(
            error instanceof SyntaxError ||
            (error instanceof Error &&
              error.message.startsWith('Missing committed revisions record'))
          )
        )
          throw error;
        snapshots.push({
          ref,
          kind: 'unavailable',
          status: 'unknown',
          reason: 'Historical revision snapshot unavailable',
        });
      }
    }
    return snapshots;
  }

  async evolution(
    id: string,
    collection: 'revisions' | 'memories',
  ): Promise<JsonObject[]> {
    const [secrets, runs, snapshots] = await Promise.all([
      this.secrets(id),
      this.owned('evolution-runs', id),
      collection === 'memories'
        ? this.owned('memory-revisions', id)
        : this.revisionSnapshots(id),
    ]);
    const memory = collection === 'memories';
    const depths = memory ? undefined : revisionDepths(snapshots);
    const attempts = new Map(
      runs
        .filter((run) => run.kind === (memory ? 'memory' : 'reflection'))
        .map((run) => [run.evolutionId, run]),
    );
    const artifacts = new Map(
      snapshots.map((snapshot) => [
        snapshot.ref,
        snapshot.artifactRef ?? snapshot.resourceRef,
      ]),
    );
    const byRef = new Map(snapshots.map((s) => [s.ref, s]));
    const strategy = memory ? null : await strategyCheckpoint(this.records(id));
    const reviews = new Map(
      memory
        ? []
        : [...attempts.values()].map(
            (run) => [run, strategyReview(run, strategy)] as const,
          ),
    );
    const activated = new Set(
      [...reviews.values()]
        .filter((review) => review.status === 'activated')
        .map((review) => review.revision),
    );
    const traces = new Map<string, JsonObject[]>();
    const firstCalls = new Map<string, Map<string, JsonObject>>();
    if (!memory && (snapshots.length || activated.size)) {
      const journal = this.records(id).journal;
      const calls = journal
        ? [...(await journal.index()).attempts.values()]
        : await this.ownedReceipts(id);
      const initial = snapshots.find((r) => r.kind === 'initial')?.ref;
      for (const call of calls.sort(compareCalls)) {
        const policyRef = call.policyRevisionRef ?? call.revisionRef ?? initial;
        if (
          typeof policyRef === 'string' &&
          (artifacts.has(policyRef) || activated.has(policyRef)) &&
          call.parentCallId === 'root' &&
          String(call.path).startsWith('steps/')
        ) {
          const trace = traces.get(policyRef) ?? [];
          trace.push(executionTrace(call));
          traces.set(policyRef, trace);
        }
        const { revisionRef, bindingId } = call;
        if (
          typeof revisionRef !== 'string' ||
          typeof bindingId !== 'string' ||
          !artifacts.has(revisionRef)
        )
          continue;
        const byBinding =
          firstCalls.get(revisionRef) ?? new Map<string, JsonObject>();
        const previous = byBinding.get(bindingId);
        if (!previous || compareCalls(call, previous) < 0)
          byBinding.set(bindingId, call);
        firstCalls.set(revisionRef, byBinding);
      }
    }
    const details = (run: JsonObject | undefined): JsonObject => ({
      evolutionId: run?.evolutionId ?? null,
      finishedAt: optionalText(run?.finishedAt),
      evidenceViewRef: optionalText(run?.evidenceViewRef),
      evidenceView: optionalText(run?.evidenceView),
      authority: optionalText(run?.authority),
      grants: run?.grants ?? [],
      triggerOn: optionalText(run?.triggerOn),
      triggerCount:
        typeof run?.triggerCount === 'number' ? run.triggerCount : null,
      triggerEvery:
        typeof run?.triggerEvery === 'number' ? run.triggerEvery : null,
      inProgress: isEvolutionInProgress(run?.status),
    });
    const plugins = new Map<JsonValue | undefined, JsonObject[]>();
    if (
      !memory &&
      snapshots.some(
        (entry) => entry.transition && object(entry.transition).plugins,
      )
    ) {
      const [calls, loads, repairs] = await Promise.all([
        this.ownedReceipts(id),
        this.owned('plugin-loads', id),
        this.owned('plugin-repairs', id),
      ]);
      for (const entry of snapshots)
        if (entry.transition)
          plugins.set(entry.ref, pluginEvidence(entry, calls, loads, repairs));
    }
    const records: JsonObject[] = snapshots.map((entry) => {
      const run =
        attempts.get(entry.evolutionId) ??
        (entry.kind === 'unavailable'
          ? [...attempts.values()].find(
              (r) => r.reflectionRevisionRef === entry.ref,
            )
          : undefined);
      if (run) attempts.delete(run.evolutionId);
      return {
        id: entry.ref ?? null,
        ...details(run),
        ...(memory
          ? { binding: 'memory' }
          : {
              ...(Array.isArray(entry.bindings)
                ? {
                    bindings: entry.bindings,
                    changedBindings: entry.changedBindings ?? [],
                  }
                : { binding: entry.binding ?? null }),
              depth: depths!.get(String(entry.ref)) ?? 0,
              hasStrategy: !!entry.strategy,
              configChanges: entry.configChanges ?? [],
              strategyChanges: strategyChanges(
                entry,
                byRef.get(entry.parentRef),
              ),
              continuation: entry.continuation ?? [],
              restoredFrom: entry.restoredFrom ?? null,
              executions: traces.get(String(entry.ref)) ?? [],
              ...(plugins.has(entry.ref)
                ? { plugins: plugins.get(entry.ref)! }
                : {}),
              snapshotMissing: entry.kind === 'unavailable',
              firstCalls: [
                ...(firstCalls.get(String(entry.ref))?.values() ?? []),
              ]
                .filter(
                  (call) =>
                    Array.isArray(entry.changedBindings) &&
                    entry.changedBindings.includes(string(call.bindingId)),
                )
                .map((call) => ({
                  bindingId: string(call.bindingId),
                  callId: string(call.callId),
                  path: optionalText(call.path),
                })),
              hasConfiguration: revisionParameterPaths(entry).length > 0,
              hasResources:
                !Array.isArray(entry.sourceRoots) ||
                entry.sourceRoots.length > 0,
            }),
        kind: entry.kind ?? 'legacy',
        parentRef: entry.parentRef ?? null,
        parentArtifactRef:
          entry.parentArtifactRef ?? artifacts.get(entry.parentRef) ?? null,
        resourceRef: entry.artifactRef ?? entry.resourceRef ?? null,
        reason: run?.reason ?? entry.reason ?? null,
        status: run?.status ?? entry.status ?? 'unknown',
        path: run?.triggerPath ?? entry.triggerPath ?? null,
        startedAt: run?.startedAt ?? entry.startedAt ?? null,
        callId: run?.callId ?? entry.callId ?? null,
      };
    });
    // An interrupted attempt keeps its last durable phase for recovery. It
    // stops being live when its experiment ends, even without a final receipt.
    const pending = [...attempts.values()].some((run) =>
      isEvolutionInProgress(run.status),
    );
    const ended =
      pending &&
      ['failed', 'cancelled', 'succeeded', 'degraded'].includes(
        String((await this.experiment(id)).status),
      );
    for (const run of attempts.values()) {
      const update = reviews.get(run);
      const interrupted = ended && isEvolutionInProgress(run.status);
      records.push({
        id: run.evolutionId ?? null,
        binding: memory ? 'memory' : null,
        kind: 'attempt',
        ...(typeof run.library === 'string'
          ? {
              library: run.library,
              trigger: run.trigger ?? null,
              warnings: run.warnings ?? [],
              results: Array.isArray(run.results)
                ? run.results.map((entry) => {
                    const { origin, callId, status, reason } = object(entry);
                    return { origin, callId, status, reason };
                  })
                : [],
            }
          : {}),
        ...details(run),
        ...(interrupted && { inProgress: false }),
        parentRef: run.parentRef ?? null,
        parentArtifactRef: run.parentArtifactRef ?? null,
        resourceRef: null,
        reason: interrupted
          ? [
              'Experiment ended before this attempt recorded a final outcome.',
              run.reason,
            ]
              .filter(Boolean)
              .join(' ')
          : (run.reason ?? null),
        status: run.status ?? 'unknown',
        ...(update?.revision
          ? {
              status: update.status,
              reason: update.reason,
              inProgress: update.status === 'pending',
              parentRef: update.parent,
              strategyVersion: update.revision,
              ...(update.status === 'activated'
                ? { executions: traces.get(update.revision) ?? [] }
                : {}),
              strategyChanges: update.changes.map((path) => ({
                path,
                action: 'changed',
              })),
            }
          : {}),
        path: run.triggerPath ?? null,
        callId: run.callId ?? null,
        startedAt: run.startedAt ?? null,
      });
    }
    records.sort(
      (a, b) =>
        String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')) ||
        Number(b.depth ?? 0) - Number(a.depth ?? 0) ||
        String(a.id).localeCompare(String(b.id)),
    );
    return records.map((record) => object(this.clean(record, secrets)));
  }

  async adaptive(id: string): Promise<JsonObject> {
    const experiment = await this.experiment(id, true);
    const revisions = await this.evolution(id, 'revisions');
    const official = object(experiment.official ?? {});
    const usage = object(experiment.usage ?? {});
    return {
      experimentId: id,
      status: experiment.status ?? 'unknown',
      revisions,
      official:
        typeof official.status === 'string'
          ? {
              ...officialScores(official),
              reports: official.reports ?? [],
              protocolDigest: official.protocolDigest ?? null,
            }
          : null,
      usage: Object.fromEntries(
        Object.entries(usage).filter(([, v]) => typeof v === 'number'),
      ),
      knownTokens: typeof usage.tokens === 'number' ? usage.tokens : null,
    };
  }
  async assertRevision(id: string, ref: string): Promise<void> {
    await this.assertSnapshot('revisions', id, ref);
  }
  async assertMemory(id: string, ref: string): Promise<void> {
    await this.assertSnapshot('memories', id, ref);
  }
  private async assertSnapshot(
    collection: 'revisions' | 'memories',
    id: string,
    ref: string,
  ): Promise<void> {
    await this.experiment(id);
    const snapshot = await this.records(id).read(
      collection === 'memories' ? 'memory-revisions' : collection,
      safeId(ref),
    );
    if (snapshot.experimentId !== id)
      throw Object.assign(new Error('Snapshot not found in experiment'), {
        statusCode: 404,
      });
  }

  /** Project application metadata without sending raw file bytes to the browser. */
  async applicationPreview(id: string, value: JsonObject): Promise<JsonObject> {
    return object(
      this.clean(
        {
          applicationAllowed: value.applicationAllowed ?? false,
          restrictions: value.restrictions ?? [],
          changes: value.changes ?? [],
          destinations: value.destinations ?? [],
        },
        await this.secrets(id),
      ),
    );
  }

  async configurationPreview(id: string): Promise<JsonPreview | null> {
    const recipe = await this.configuration(id);
    return recipe === null ? null : this.previewClean(recipe);
  }

  async details(id: string): Promise<ExperimentDetails> {
    return (await this.savedResult(id)).details;
  }

  async savedResult(
    id: string,
  ): Promise<{ details: ExperimentDetails; output: JsonValue | undefined }> {
    const [record, secrets, candidates, measurements] = await Promise.all([
      this.experiment(id, true),
      this.secrets(id),
      this.records(id).objects('candidates'),
      this.records(id).objects('measurements'),
    ]);
    // Redact dynamic keys before encoding paths. The preview and references share the same sanitized tree.
    const output =
      record.output === undefined
        ? undefined
        : this.clean(
            record.output,
            payloadSecrets(record.output, secrets),
            true,
          );
    const result = output === undefined ? null : this.previewClean(output);
    const candidateRefs = new Set(
      candidates.headers.map((entry) => string(entry.ref)),
    );
    const measurementRefs = new Set(
      measurements.headers.map((entry) => string(entry.ref)),
    );

    const resultReferences: ResultReference[] = [];
    // The preview limit applies to display only. References come from the entire saved output.
    if (output !== undefined)
      recordedStrings(output, '', (ref, path) => {
        const kind = candidateRefs.has(ref)
          ? 'candidate'
          : measurementRefs.has(ref)
            ? 'measurement'
            : undefined;
        if (kind) resultReferences.push({ kind, ref, path });
      });
    return {
      output,
      details: {
        configuration: this.preview(record.recipe, secrets),
        result,
        outputUnavailableReason:
          typeof record.outputUnavailableReason === 'string'
            ? redactText(record.outputUnavailableReason, secrets)
            : null,
        partialOutput: this.preview(record.partialOutput, secrets),
        resultReferences,
      },
    };
  }

  /** Access is limited to direct recorded links, never arbitrary artifact IDs or host paths. */
  async artifact(
    id: string,
    ref: string,
    path?: string,
    offset = 0,
    limit = 50,
  ): Promise<ArtifactPreview> {
    if (!(await this.hasArtifactRef(id, ref)))
      throw Object.assign(new Error('Artifact not found in experiment'), {
        statusCode: 404,
      });
    const raw = await this.artifactsFor(id).readJson(ref),
      secrets = await this.secrets(id);
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      raw.kind === 'file-tree'
    ) {
      const tree = parseFileTree(raw);
      const files = page(
        tree.files.map((file) => ({
          path: file.path,
          bytes: Buffer.byteLength(file.base64, 'base64'),
          ...(restrictedFile(file.path)
            ? {}
            : {
                digest: createHash('sha256')
                  .update(Buffer.from(file.base64, 'base64'))
                  .digest('hex'),
              }),
        })),
        offset,
        limit,
      );
      if (path === undefined)
        return {
          ref,
          kind: 'file-tree',
          files,
          content: null,
          unavailable: null,
        };
      const file = tree.files.find((entry) => entry.path === path);
      if (!file)
        throw Object.assign(new Error('File not found in artifact'), {
          statusCode: 404,
        });
      if (restrictedFile(path))
        return {
          ref,
          kind: 'file-tree',
          files,
          content: null,
          unavailable: 'Sensitive file content is restricted.',
        };
      if (file.base64.length > (1024 * 1024 * 4) / 3)
        return {
          ref,
          kind: 'file-tree',
          files,
          content: null,
          unavailable: 'File exceeds the 1 MiB text preview limit.',
        };
      const bytes = Buffer.from(file.base64, 'base64');
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return {
          ref,
          kind: 'file-tree',
          files,
          content: null,
          unavailable: 'Binary content is not previewed.',
        };
      }
      if (text.includes('\0'))
        return {
          ref,
          kind: 'file-tree',
          files,
          content: null,
          unavailable: 'Binary content is not previewed.',
        };
      // Ordinary source and documentation are not credential assignments.
      // Replace confirmed secret values and embedded private keys only.
      text = redactText(text, secrets).replace(
        /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
        '[REDACTED]',
      );
      return {
        ref,
        kind: 'file-tree',
        files,
        content: { text: text.slice(0, 32768), truncated: text.length > 32768 },
        unavailable: null,
      };
    }
    if (path !== undefined)
      throw Object.assign(new Error('Artifact is not a file tree'), {
        statusCode: 400,
      });
    return {
      ref,
      kind: 'json',
      files: null,
      content: this.preview(raw, secrets),
      unavailable: null,
    };
  }

  private async visibleStatus(record: JsonObject): Promise<string> {
    return record.status === 'running' &&
      !(await isExecutionActive(this.directory, string(record.id)))
      ? 'unconfirmed'
      : string(record.status);
  }
  private async summary(
    record: JsonObject,
    secrets: string[],
  ): Promise<ExperimentSummary> {
    return {
      id: string(record.id),
      recipeId: optionalText(record.recipeId),
      policyRef: experimentPolicyRef(record),
      status: await this.visibleStatus(record),
      startedAt: optionalText(record.startedAt),
      finishedAt: optionalText(record.finishedAt),
      error:
        typeof record.error === 'string'
          ? redactText(record.error, secrets)
          : null,
    };
  }
  async experiments(
    offset = 0,
    limit = 50,
    policy?: string,
    search = '',
  ): Promise<ExperimentPage> {
    const entries = this.facts.catalog
      ? await this.facts.catalog()
      : await includeWatchdogStartups(
          this.facts,
          await this.facts.list('experiments'),
        );
    const policies = [
      ...new Set(
        entries.flatMap((entry) => {
          const ref = experimentPolicyRef(entry);
          return ref ? [ref] : [];
        }),
      ),
    ].sort();
    entries.sort(
      (a, b) =>
        String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')) ||
        string(a.id).localeCompare(string(b.id)),
    );
    const term = search.trim().toLowerCase();
    // Resolve ownership before filtering by status, including rows beyond this page.
    if (term && ('running'.includes(term) || 'unconfirmed'.includes(term))) {
      for (const [index, entry] of entries.entries())
        if (entry.status === 'running')
          entries[index] = {
            ...entry,
            status: await this.visibleStatus(entry),
          };
    }
    const selected = page(
      entries.filter(
        (entry) =>
          (!policy || experimentPolicyRef(entry) === policy) &&
          (!term ||
            [entry.id, entry.recipeId, entry.status, experimentPolicyRef(entry)]
              .join(' ')
              .toLowerCase()
              .includes(term)),
      ),
      offset,
      limit,
    );
    return {
      ...selected,
      policies,
      items: await Promise.all(
        selected.items.map(async (entry) => {
          const id = string(entry.id);
          try {
            if (entry.status !== 'unreadable')
              return await this.summary(
                entry,
                typeof entry.error === 'string' ? await this.secrets(id) : [],
              );
          } catch {
            // A corrupt definition may prevent redaction. Never expose the original error.
          }
          return {
            id,
            status: 'unreadable',
            recipeId: null,
            policyRef: null,
            startedAt: null,
            finishedAt: null,
            error:
              'Cannot read this experiment. Check its records and file permissions.',
          };
        }),
      ),
    };
  }
  private async measurementCounts(
    id: string,
  ): Promise<NonNullable<ExperimentOverview['measurementCounts']>> {
    const rows = await this.records(id).objects('measurements');
    const counts = {
      total: rows.headers.length,
      complete: 0,
      incomplete: 0,
      failed: 0,
      cancelled: 0,
      unknown: 0,
    };
    for (const header of rows.headers) {
      // Older journals only indexed identity and timing. Load those facts one at a time.
      let row = header;
      if (header.status === undefined || header.coverage === undefined) {
        try {
          row = await rows.load(header);
        } catch (error) {
          if (
            !missing(error) &&
            !(error instanceof Error && missing(error.cause))
          )
            throw error;
          counts.unknown++;
          continue;
        }
      }
      if (row.status === 'succeeded') {
        if (row.coverage === 'complete') counts.complete++;
        else counts.incomplete++;
      } else if (row.status === 'failed' || row.status === 'cancelled')
        counts[row.status]++;
      else counts.unknown++;
    }
    return counts;
  }
  async overview(
    id: string,
    options: { includeMeasurementCounts?: boolean } = {},
  ): Promise<ExperimentOverview> {
    const record = await this.experiment(id),
      secrets = await this.secrets(id);
    const incidents = await readWatchdog(this.facts, id);
    const declaration = record.recipe
      ? object(record.recipe).watchdog
      : undefined;
    const config = declaration && object(this.clean(declaration, secrets));
    let usage: Record<string, number> | null =
      record.usage === undefined ? null : numbers(record.usage);
    try {
      usage = numbers(await this.records(id).read('budgets', id));
    } catch (error) {
      if (!missing(error)) throw error;
    }
    return {
      ...(await this.summary(record, secrets)),
      ...(options.includeMeasurementCounts && {
        measurementCounts: await this.measurementCounts(id),
      }),
      ...(record.failedCall && {
        failedCall: {
          callId: string(object(record.failedCall).callId),
          attemptId: string(object(record.failedCall).attemptId),
        },
      }),
      ...(typeof record.reflectionEnabled === 'boolean' && {
        reflectionEnabled: record.reflectionEnabled,
      }),
      observedAt: new Date().toISOString(),
      ...(record.evolution &&
      typeof object(record.evolution).memoryLibrary === 'string'
        ? { memoryLibrary: string(object(record.evolution).memoryLibrary) }
        : {}),
      ...(declaration === false && { watchdogConfig: false as const }),
      ...(config && {
        watchdogConfig: {
          mode: string(config.mode),
          agentRef: optionalText(config.agentRef),
          promptFile: optionalText(config.promptFile),
        },
      }),
      ...(incidents.length || config
        ? {
            watchdog: incidents.map((raw) => {
              const item = object(this.clean(raw, secrets));
              const notes = (value: JsonValue | undefined) =>
                Array.isArray(value) ? value.map((note) => string(note)) : [];
              return {
                id: string(item.id),
                at: string(item.at),
                mode: string(item.mode),
                trigger: string(item.trigger),
                detail: string(item.detail),
                decision: optionalText(item.decision),
                reason: optionalText(item.reason),
                actions: notes(item.actions),
                changedFields: notes(item.changedFields),
                replayProgress: optionalText(item.replayProgress),
                evidence: notes(item.evidence),
                outcome: string(item.outcome),
                error: optionalText(item.error),
              };
            }),
          }
        : {}),
      usage,
      ...(record.official && typeof object(record.official).status === 'string'
        ? { official: officialScores(object(record.official)) }
        : {}),
      limits: numbers(record.recipe ? object(record.recipe).budget : undefined),
    };
  }
  private readonly callScans = new Map<string, Promise<JsonObject[]>>();

  private async *scanOwned(
    kind: string,
    id: string,
  ): AsyncGenerator<JsonObject> {
    await this.experiment(id);
    yield* this.records(id).scan(kind);
  }

  /** Share concurrent scans; retain only list/provenance fields, never call payloads. */
  private compactCalls(id: string): Promise<JsonObject[]> {
    const pending = this.callScans.get(id);
    if (pending) return pending;
    const scan = async (): Promise<JsonObject[]> => {
      const records: JsonObject[] = [];
      await this.experiment(id);
      const source = this.records(id).compact('calls');
      for await (const entry of source) {
        const compact: JsonObject = {};
        for (const key of [
          'experimentId',
          'callId',
          'strategyCall',
          'sessionId',
          'sessionAttemptId',
          'stepPath',
          'attemptId',
          'parentCallId',
          'bindingId',
          'memoryRef',
          'revisionRef',
          'policyRevisionRef',
          'pluginId',
          'contractId',
          'path',
          'status',
          'startedAt',
          'finishedAt',
          'error',
          'errorPreview',
        ])
          if (entry[key] !== undefined) compact[key] = entry[key];
        const metadata = entry.metadata;
        if (
          metadata &&
          typeof metadata === 'object' &&
          !Array.isArray(metadata) &&
          metadata.memory
        )
          compact.metadata = { memory: metadata.memory };
        if (
          metadata &&
          typeof metadata === 'object' &&
          !Array.isArray(metadata) &&
          typeof metadata.memoryVersionRef === 'string'
        )
          compact.memoryRef = metadata.memoryVersionRef;
        if (typeof entry.memoryVersion === 'string')
          compact.memoryRef = entry.memoryVersion;
        compact.output = entry.outputLinks ?? candidateLinks(entry.output);
        records.push(compact);
      }
      return records;
    };
    const pendingScan = scan().finally(() => {
      this.callScans.delete(id);
    });
    this.callScans.set(id, pendingScan);
    return pendingScan;
  }

  private async ownedReceipts(id: string): Promise<JsonObject[]> {
    const records: JsonObject[] = [];
    for await (const entry of this.scanOwned('calls', id)) records.push(entry);
    return records;
  }
  private async owned(kind: string, id: string): Promise<JsonObject[]> {
    if (kind === 'calls') return this.compactCalls(id);
    const records: JsonObject[] = [];
    for await (const entry of this.scanOwned(kind, id)) records.push(entry);
    return records;
  }
  private call(
    record: JsonObject,
    secrets: string[],
    paths = new Map<string, string>(),
  ): CallSummary {
    const error = record.error ?? record.errorPreview;
    const metadata = record.metadata;
    const memory =
      metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? metadata.memory
        : undefined;
    return {
      ...(typeof record.sessionId === 'string'
        ? { sessionId: redactText(record.sessionId, secrets) }
        : {}),
      ...(typeof record.sessionAttemptId === 'string'
        ? { sessionAttemptId: redactText(record.sessionAttemptId, secrets) }
        : {}),
      ...(Array.isArray(record.stepPath)
        ? {
            stepPath: record.stepPath.map((step) =>
              redactText(string(step), secrets),
            ),
          }
        : {}),
      callId: string(record.callId),
      ...(memory &&
      typeof memory === 'object' &&
      !Array.isArray(memory) &&
      typeof memory.library === 'string' &&
      typeof memory.sessionId === 'string' &&
      (typeof memory.version === 'string' || memory.version === null)
        ? {
            memory: {
              library: memory.library,
              version: memory.version,
              sessionId: memory.sessionId,
            },
          }
        : {}),
      ...(this.facts.forExperiment ? { attemptId: attemptKey(record) } : {}),
      parentCallId: optionalText(record.parentCallId),
      bindingId: string(record.bindingId),
      pluginId: string(record.pluginId),
      contractId: optionalText(record.contractId),
      path: optionalText(record.path),
      revisionRef: optionalText(record.revisionRef),
      ...(typeof record.policyRevisionRef === 'string'
        ? { policyRevisionRef: record.policyRevisionRef }
        : {}),
      memoryRef: optionalText(
        record.memoryRef ??
          record.memoryVersion ??
          (record.metadata &&
          typeof record.metadata === 'object' &&
          !Array.isArray(record.metadata)
            ? record.metadata.memoryVersionRef
            : null),
      ),
      triggerPath:
        record.bindingId === '_reflection' || record.bindingId === '_memory'
          ? (paths.get(String(record.callId)) ??
            paths.get(String(record.path)) ??
            null)
          : null,
      status: string(record.status),
      startedAt: optionalText(record.startedAt),
      finishedAt: optionalText(record.finishedAt),
      error:
        typeof error === 'string'
          ? redactText(error, payloadSecrets(record.input, secrets))
          : null,
    };
  }
  /** Return latest summaries. The cursor covers the first page's committed prefix. */
  async snapshot(
    id: string,
    offset = 0,
    limit = 500,
    seq?: number,
  ): Promise<ExperimentUpdates> {
    const store = this.records(id).journal;
    if (store) return this.recordPage(id, store, 0, offset, limit, seq);
    // SDK hosts may supply a FactStore without a journal. Refresh those pages in full.
    const size = Math.min(100, limit);
    const [calls, candidates, measurements] = await Promise.all([
      this.calls(id, offset, size),
      this.candidates(id, offset, size),
      this.measurements(id, offset, size),
    ]);
    return {
      seq: null,
      nextOffset:
        calls.nextOffset ?? candidates.nextOffset ?? measurements.nextOffset,
      calls: calls.items,
      candidates: candidates.items,
      measurements: measurements.items,
    };
  }

  async changes(
    id: string,
    after: number,
    offset = 0,
    limit = 500,
    seq?: number,
  ): Promise<ExperimentUpdates> {
    const store = this.records(id).journal;
    if (!store) throw new Error('This store supports snapshot queries only');
    return this.recordPage(id, store, after, offset, limit, seq);
  }

  private async recordPage(
    id: string,
    store: JournalReader,
    after: number,
    offset: number,
    limit: number,
    seq?: number,
  ): Promise<ExperimentUpdates> {
    const index = await store.index();
    if (!index.head.committedSeq) await this.experiment(id);
    const batch = index.records.page(
      index.head.committedSeq,
      after,
      offset,
      limit,
      seq,
    );
    if (
      !batch.calls.length &&
      !batch.candidates.length &&
      !batch.measurements.length
    )
      return {
        seq: batch.seq,
        nextOffset: null,
        calls: [],
        candidates: [],
        measurements: [],
      };
    const [secrets, paths] = await Promise.all([
      this.secrets(id),
      this.evolutionPaths(id),
    ]);
    // A damaged payload must not hide independently readable collections.
    const [candidates, measurements] = await Promise.all([
      projectRows('Candidate', batch.candidates, async (ref) =>
        this.candidate(
          await store.published(index, 'candidates', ref),
          recordedLineage(index),
        ),
      ),
      projectRows('Measurement', batch.measurements, async (ref) =>
        this.measurementSummary(
          id,
          await publishedMeasurement(store, index, ref),
          secrets,
        ),
      ),
    ]);
    return {
      seq: batch.seq,
      nextOffset: batch.nextOffset,
      calls: batch.calls.map((key) =>
        this.call(index.calls.get(key)!, secrets, paths),
      ),
      candidates: candidates.rows,
      measurements: measurements.rows,
      ...(candidates.error ? { candidateError: candidates.error } : {}),
      ...(measurements.error ? { measurementError: measurements.error } : {}),
    };
  }
  private candidate(value: JsonObject, lineage: Lineage): CandidateSummary {
    const ref = string(value.ref);
    return {
      ref,
      parentRef: optionalText(value.parentRef),
      artifactRef: string(value.artifactRef),
      ...this.provenance(lineage, ref),
    };
  }
  async calls(id: string, offset = 0, limit = 50): Promise<Page<CallSummary>> {
    const paths = await this.evolutionPaths(id);
    const entries = await this.owned('calls', id),
      secrets = await this.secrets(id);
    entries.sort(compareCalls);
    const selected = page(entries, offset, limit, callSummaryPageLimit);
    return {
      ...selected,
      items: selected.items.map((entry) => this.call(entry, secrets, paths)),
    };
  }
  async attempts(id: string, callId: string): Promise<AttemptSummary[]> {
    const [rows, secrets, paths] = await Promise.all([
      this.records(id).attempts(callId),
      this.secrets(id),
      this.evolutionPaths(id),
    ]);
    return rows.map(({ receipt, ...links }) => ({
      ...this.call(receipt, secrets, paths),
      ...links,
    }));
  }
  async agentPayload(
    id: string,
    callId: string,
    ref: string,
    attemptId?: string,
  ): Promise<import('node:fs').ReadStream> {
    const call = await this.records(id).traceSource(callId, attemptId);
    const directory = this.agentCallDirectory(id, callId, call);
    if (!directory) throw new Error('Agent record storage is unavailable');
    return streamAgentPayload(directory, ref);
  }
  private agentCallDirectory(
    id: string,
    callId: string,
    call: JsonObject,
  ): string | null {
    return this.directory
      ? join(
          this.directory,
          'experiments',
          safeId(id),
          'traces',
          safeId(callId),
          ...(typeof call.attemptId === 'string'
            ? ['attempts', safeId(call.attemptId)]
            : []),
        )
      : null;
  }
  async callTrace(
    id: string,
    callId: string,
    offset = 0,
    limit = 50,
    attemptId?: string,
  ): Promise<CallTrace> {
    const call = await this.records(id).traceSource(callId, attemptId);
    const directory = this.agentCallDirectory(id, callId, call);
    if (!directory)
      return {
        ...page([], offset, limit, callTracePageLimit),
        unavailable: 'Agent record storage is unavailable',
        recording: 'unavailable',
        incomplete: false,
        finalResponses: [],
      };
    try {
      const records = await readAgentRecords(
        directory,
        offset,
        limit,
        typeof call.finishedAt === 'string',
      );
      return {
        items: records.items.map((item) => ({
          sequence: item.sequence,
          round: item.round,
          at: item.recordedAt,
          type: item.type,
          runId: item.runId,
          native: item.native ?? null,
          event:
            item.type === 'task.submitted' ? { type: item.type } : item.event,
          payloadRef:
            item.type === 'task.submitted' ? null : (item.payload?.ref ?? null),
        })),
        total: records.total,
        nextOffset:
          records.nextAfter < records.total ? records.nextAfter : null,
        unavailable: null,
        recording: records.recording,
        incomplete: records.recording === 'interrupted' || records.gaps > 0,
        finalResponses: records.finalResponses,
      };
    } catch (error) {
      if (missing(error))
        return {
          ...page([], offset, limit, callTracePageLimit),
          unavailable: 'No agent record has been saved for this call',
          recording: 'unavailable',
          incomplete: false,
          finalResponses: [],
        };
      throw error;
    }
  }
  async callInstructions(
    id: string,
    callId: string,
    runId = 'main',
    attemptId?: string,
  ): Promise<CallInstructions> {
    const call = await this.records(id).traceSource(callId, attemptId);
    const directory = this.agentCallDirectory(id, callId, call);
    const [records, snapshot, knownSecrets] = await Promise.all([
      directory
        ? readAgentRecords(
            directory,
            0,
            1,
            typeof call.finishedAt === 'string',
            runId,
          ).catch((error: unknown) => {
            if (missing(error)) return null;
            throw error;
          })
        : null,
      typeof call.agentProjectArtifactRef === 'string'
        ? this.artifactsFor(id).readJson(call.agentProjectArtifactRef)
        : null,
      this.secrets(id),
    ]);
    const secrets = payloadSecrets(call.input ?? null, knownSecrets);
    const previewText = (value: string): JsonPreview => {
      const text = redactText(value, secrets).replace(
        /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
        '[REDACTED]',
      );
      return { text: text.slice(0, 32768), truncated: text.length > 32768 };
    };
    const submission = records?.submitted;
    const event =
      submission?.payload && directory
        ? object(
            JSON.parse(
              (
                await readAgentPayload(directory, submission.payload.ref)
              ).toString('utf8'),
            ),
          )
        : submission
          ? object(submission.event)
          : undefined;
    const instructionPaths = [
      'AGENTS.md',
      'CLAUDE.md',
      'context/instructions.md',
    ];
    const files = snapshot ? parseFileTree(snapshot).files : [];
    const delegation = records?.delegation;
    return {
      submittedTask:
        typeof event?.text === 'string' ? previewText(event.text) : null,
      delegation: delegation
        ? {
            parentRunId: delegation.parentRunId,
            sequence: delegation.sequence,
            message: delegation.message
              ? previewText(delegation.message)
              : null,
          }
        : null,
      workspaceInstructions: instructionPaths.flatMap((path) => {
        const file = files.find((entry) => entry.path === path);
        return file
          ? [
              {
                path,
                content: previewText(
                  Buffer.from(file.base64, 'base64').toString('utf8'),
                ),
              },
            ]
          : [];
      }),
    };
  }
  async callDetail(
    id: string,
    callId: string,
    attemptId?: string,
  ): Promise<CallDetail> {
    const record = await this.records(id).call(callId, attemptId);
    const secrets = payloadSecrets(
      record.input ?? null,
      await this.secrets(id),
    );
    const summary = this.call(record, secrets, await this.evolutionPaths(id));
    const memory: Pick<CallDetail, 'memoryQueries'> = {};
    if (summary.memory) {
      const queries = object(record.metadata ?? {}).memoryQueries;
      if (Array.isArray(queries))
        memory.memoryQueries = queries.map((raw) => {
          const query = object(raw);
          return {
            name: string(query.name),
            bytes: typeof query.bytes === 'number' ? query.bytes : 0,
            status: string(query.status),
            input: JSON.stringify(this.clean(query.input ?? {}, secrets)),
          };
        });
    }
    return {
      ...summary,
      ...memory,
      input: this.preview(record.input, secrets),
      output: this.preview(record.output, secrets),
    };
  }
  private provenance(lineage: Lineage, ref: string) {
    for (const creator of lineage.creators(ref)) {
      let key: string | undefined = creator;
      const seen = new Set<string>();
      let originPath: string | null = null;
      let batchPosition: number | undefined;
      while (key && !seen.has(key)) {
        seen.add(key);
        const receipt = lineage.attempts.get(key);
        if (!receipt) break;
        const path = optionalText(receipt.path);
        if (
          path &&
          (receipt.parentCallId === 'root' || receipt.parentCallId == null) &&
          (receipt.strategyCall === true ||
            path.startsWith('steps/') ||
            path.startsWith('loop/'))
        )
          originPath ??= path;
        const batch = object(
          receipt.outputLinks ?? candidateLinks(receipt.output),
        ).candidateRefs;
        if (Array.isArray(batch) && batch.length > 1 && batch.includes(ref))
          batchPosition = batch.indexOf(ref) + 1;
        key = lineage.parents.get(key);
      }
      if (lineage.recorded || originPath)
        return {
          originPath,
          batchPosition,
          ...(lineage.recorded ? { createdByAttemptId: creator } : {}),
        };
    }
    return { originPath: null };
  }

  async candidates(
    id: string,
    offset = 0,
    limit = 50,
  ): Promise<Page<CandidateSummary>> {
    const reader = this.records(id);
    const [rows, lineage] = await Promise.all([
      reader.objects('candidates'),
      reader.journal
        ? reader.journal.index().then(recordedLineage)
        : this.compactCalls(id).then(snapshotLineage),
      this.experiment(id),
    ]);
    const selected = page(
      rows.headers.sort((a, b) => string(a.ref).localeCompare(string(b.ref))),
      offset,
      limit,
    );
    return {
      ...selected,
      items: await Promise.all(
        selected.items.map(async (row) =>
          this.candidate(await rows.load(row), lineage),
        ),
      ),
    };
  }

  private async measurementRows(id: string, candidate?: string) {
    await this.experiment(id);
    const rows = await this.records(id).objects('measurements', candidate);
    rows.headers.sort(
      (a, b) =>
        String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')) ||
        string(a.ref).localeCompare(string(b.ref)),
    );
    return rows;
  }

  private async metrics(
    id: string,
    rawMetrics: JsonValue,
    secrets: string[],
    definitions = new Map<string, Promise<JsonObject>>(),
  ): Promise<MetricObservation[]> {
    return Promise.all(
      Object.entries(object(rawMetrics)).map(
        async ([name, raw]): Promise<MetricObservation> => {
          const metric = object(raw),
            definitionRef = string(metric.definitionRef);
          let pending = definitions.get(definitionRef);
          if (!pending) {
            pending = this.artifactsFor(id)
              .readJson(definitionRef)
              .then(object);
            definitions.set(definitionRef, pending);
          }
          const definition = await pending;
          const value = metric.value === null ? {} : object(metric.value);
          const values: Record<string, number | null> = {};
          for (const [key, number] of Object.entries(value))
            if (number === null || typeof number === 'number')
              values[key] = number;
          return {
            name,
            definitionRef,
            unit: string(definition.unit),
            description: redactText(string(definition.description), secrets),
            status: string(metric.status),
            reason:
              typeof metric.reason === 'string'
                ? redactText(metric.reason, secrets)
                : null,
            values,
          };
        },
      ),
    );
  }

  private async ownedMeasurement(id: string, ref: string): Promise<JsonObject> {
    const record = await this.records(id).read('measurements', ref);
    if (record.experimentId !== id)
      throw Object.assign(new Error('Measurement not found in experiment'), {
        statusCode: 404,
      });
    return record;
  }
  private async readItems(
    id: string,
    measurement: JsonObject,
  ): Promise<JsonValue[]> {
    if (!measurement.itemsRef) return [];
    const list = await this.artifactsFor(id).readJson(
      string(measurement.itemsRef),
    );
    validate(measurementItemsSchema, list, 'Measurement items');
    const items = object(list).items;
    if (!Array.isArray(items)) throw new Error('Measurement items missing');
    return items;
  }

  private async metricRow(
    id: string,
    measurement: JsonObject,
    item: JsonObject | null,
    secrets: string[],
    definitions: Map<string, Promise<JsonObject>>,
  ): Promise<MetricRecord> {
    const source = item ?? measurement;
    const subject = item ? object(item.subject) : null;
    return {
      ref: string(measurement.ref),
      candidateRef: string(measurement.candidateRef),
      callId: string(measurement.callId),
      ...(typeof measurement.attemptId === 'string'
        ? { attemptId: measurement.attemptId }
        : {}),
      status: string(source.status),
      coverage: string(source.coverage),
      comparisonKey: optionalText(source.comparisonKey),
      startedAt: optionalText(measurement.startedAt),
      finishedAt: optionalText(measurement.finishedAt),
      metrics: await this.metrics(id, source.metrics!, secrets, definitions),
      item:
        item && subject
          ? {
              id: string(item.id),
              subjectKind: string(subject.kind),
              subjectId: string(subject.id),
              metricsPromoted:
                object(measurement.profile ?? {}).schemaId ===
                  'measurement.aisbench/v1' &&
                Object.entries(object(item.metrics)).length > 0 &&
                Object.entries(object(item.metrics)).every(([name, raw]) => {
                  const metric = object(raw);
                  const parent = object(
                    object(measurement.metrics)[name] ?? {},
                  );
                  const a = object(metric.source ?? {});
                  const b = object(parent.source ?? {});
                  return (
                    typeof a.artifactRef === 'string' &&
                    typeof a.pointer === 'string' &&
                    a.artifactRef === b.artifactRef &&
                    a.pointer === b.pointer
                  );
                }),
              parametersRef:
                subject.parameters === null
                  ? null
                  : string(object(subject.parameters).artifactRef),
            }
          : null,
    };
  }

  /** One immutable item file per measurement. Bound concurrent projections without rereading pages. */
  async itemMetrics(id: string, ref: string): Promise<MetricRecord[]> {
    const measurement = await this.ownedMeasurement(id, ref);
    const items = await this.readItems(id, measurement);
    if (!items.length) return [];
    const secrets = await this.secrets(id);
    const definitions = new Map<string, Promise<JsonObject>>();
    const rows: MetricRecord[] = [];
    for (let offset = 0; offset < items.length; offset += 100) {
      const batch = items.slice(offset, offset + 100);
      rows.push(
        ...(await Promise.all(
          batch.map((item) =>
            this.metricRow(id, measurement, object(item), secrets, definitions),
          ),
        )),
      );
    }
    return rows;
  }

  async metricRecords(
    id: string,
    offset = 0,
    limit = 50,
    itemMeasurement?: string,
  ): Promise<Page<MetricRecord>> {
    const rows =
      itemMeasurement === undefined
        ? await this.measurementRows(id)
        : undefined;
    const entries = rows?.headers ?? [
      await this.ownedMeasurement(id, itemMeasurement!),
    ];
    const selected = page<{ measurement: JsonObject; item: JsonObject | null }>(
      [],
      offset,
      limit,
    );
    const end = offset + limit;
    for (const entry of entries) {
      // The writer already validated item counts. Skip whole measurements outside the requested range.
      if (rows && typeof entry.itemCount === 'number') {
        const count = entry.itemCount + (entry.hasMetrics ? 1 : 0);
        if (selected.total >= end || selected.total + count <= offset) {
          selected.total += count;
          continue;
        }
      }
      const measurement = rows ? await rows.load(entry) : entry;
      if (
        itemMeasurement === undefined &&
        Object.keys(object(measurement.metrics)).length
      ) {
        if (selected.total >= offset && selected.total < end)
          selected.items.push({ measurement, item: null });
        selected.total++;
      }
      if (!measurement.itemsRef || entry.itemCount === 0) continue;
      if (typeof entry.itemCount === 'number' && selected.total >= end) {
        selected.total += entry.itemCount;
        continue;
      }
      const items = await this.readItems(id, measurement);
      const startAt = Math.max(0, offset - selected.total);
      const stopAt = Math.min(items.length, end - selected.total);
      for (let i = startAt; i < stopAt; i++)
        selected.items.push({ measurement, item: object(items[i]) });
      selected.total += items.length;
    }
    selected.nextOffset = end < selected.total ? end : null;
    const secrets = await this.secrets(id);
    const definitions = new Map<string, Promise<JsonObject>>();
    const items = await Promise.all(
      selected.items.map(({ measurement, item }) =>
        this.metricRow(id, measurement, item, secrets, definitions),
      ),
    );
    return { ...selected, items };
  }

  async aisbench(
    id: string,
    ref: string,
    section: AisbenchSection = 'summary',
    workload?: string,
    reportId?: string,
  ): Promise<AisbenchObservation[] | null> {
    const record = await this.ownedMeasurement(id, ref);
    if (
      !record.profile ||
      object(record.profile).schemaId !== 'measurement.aisbench/v1'
    )
      return null;
    const profile = object(
      await this.artifactsFor(id).readJson(
        string(object(record.profile).artifactRef),
        1024 * 1024,
      ),
    );
    const runId = profile.run && object(profile.run).runId;
    if (typeof runId !== 'string' || typeof profile.snapshotRef !== 'string')
      return [];
    const snapshot = object(
      await this.artifactsFor(id).readJson(
        profile.snapshotRef,
        16 * 1024 * 1024,
      ),
    );
    let evidence: JsonObject = {};
    let indexWarning: string | undefined;
    if (typeof record.evidenceIndexRef === 'string') {
      try {
        const index = object(
          await this.artifactsFor(id).readJson(
            record.evidenceIndexRef,
            4 * 1024 * 1024,
          ),
        );
        if (!Array.isArray(index.entries))
          throw new Error('Invalid evidence index');
        index.entries.forEach((e) => object(e));
        evidence = index;
      } catch (error) {
        indexWarning =
          error instanceof Error && error.message.includes('digest mismatch')
            ? 'The archived evidence index failed its integrity check.'
            : 'The archived evidence index could not be read.';
      }
    }
    const reports = await readAisbenchReports(
      this.directory,
      id,
      string(record.callId),
      runId,
      ref,
      this.artifactsFor(id),
      snapshot,
      evidence,
      section,
      workload,
      reportId,
    );
    const secrets = await this.secrets(id);
    const clean = (s: string): string => redactText(s, secrets);
    const table = (t: NativeDataTable): NativeDataTable => ({
      columns: t.columns.map(clean),
      rows: t.rows.map((row) => row.map(clean)),
    });
    return reports.map((r) => ({
      ...r,
      report: clean(r.report),
      engineStatus: clean(r.engineStatus),
      notes: indexWarning
        ? [indexWarning, ...r.notes.map(clean)]
        : r.notes.map(clean),
      totals: Object.fromEntries(
        Object.entries(r.totals).map(([k, v]) => [clean(k), clean(v)]),
      ),
      distribution: table(r.distribution),
      requests: table(r.requests),
      engine: table(r.engine),
      samples: table(r.samples),
    }));
  }

  async measurement(id: string, ref: string): Promise<MeasurementSummary> {
    const record = await this.ownedMeasurement(id, ref);
    return this.measurementSummary(id, record, await this.secrets(id));
  }
  private async measurementSummary(
    id: string,
    entry: JsonObject,
    secrets: string[],
  ): Promise<MeasurementSummary> {
    const metrics = await this.metrics(id, entry.metrics!, secrets);
    return {
      profileSchemaId: optionalText(object(entry.profile ?? {}).schemaId),
      diagnosticsRef: optionalText(entry.diagnosticsRef),
      ref: string(entry.ref),
      candidateRef: string(entry.candidateRef),
      callId: string(entry.callId),
      ...(typeof entry.attemptId === 'string'
        ? { attemptId: entry.attemptId }
        : {}),
      status: string(entry.status),
      coverage: string(entry.coverage),
      comparisonKey: optionalText(entry.comparisonKey),
      startedAt: optionalText(entry.startedAt),
      finishedAt: optionalText(entry.finishedAt),
      metrics,
    };
  }
  async measurements(
    id: string,
    offset = 0,
    limit = 50,
    candidate?: string,
  ): Promise<Page<MeasurementSummary>> {
    const rows = await this.measurementRows(id, candidate);
    const selected = page(rows.headers, offset, limit);
    const secrets = await this.secrets(id);
    return {
      ...selected,
      items: await Promise.all(
        selected.items.map(async (row) =>
          this.measurementSummary(id, await rows.load(row), secrets),
        ),
      ),
    };
  }
}
