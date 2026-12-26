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
  JsonObject,
  MemoryCallResult,
  MemoryOutput,
  MemoryRuntime,
  MemoryStage,
  RuntimeContext,
} from '../../contracts/index.js';
import { memoryStageContract } from '../../contracts/plugin-types/memory.js';
import { errorText } from '../../shared/errors.js';
import { digest, object, string } from '../../shared/json.js';
import { Policy } from '../policy/policy.js';
import { runtimeTools } from '../services/agent-execution/runtime-tools.js';
import { MemoryBindingError } from '../storage/memory-git.js';
import { PersistenceError } from '../storage/persistence-error.js';
import type { MemorySync } from '../services/memory-sync.js';
import { MemoryMaterials } from './memory-materials.js';
import { MemoryTools, type LocalConflict } from './memory-tools.js';
import type { MemoryHistory, MemorySelection } from './memory-history.js';
import { memoryProject } from './memory-project.js';

type InvokeStage = Parameters<MemoryRuntime['runPolicy']>[2];
interface Assignment {
  task: JsonObject;
  calls: string[];
  report?: JsonObject;
}
export function checkMemoryFailure(
  context: RuntimeContext,
  error: unknown,
): void {
  context.signal.throwIfAborted();
  if (
    error instanceof MemoryBindingError ||
    error instanceof PersistenceError ||
    (error instanceof Error && error.name === 'ExperimentBudgetExceeded')
  )
    throw error;
}

/** Completion belongs to a call, independently of individual graph commits and Git. */
export class Dreaming implements MemoryRuntime {
  readonly results = new Map<string, MemoryCallResult>();
  readonly warnings: string[] = [];
  readonly changes: JsonObject[] = [];
  syncStatus?: Awaited<ReturnType<MemorySync['publish']>> | 'failed';
  private readonly conflicts = new Map<string, LocalConflict>();
  private tasks = new Map<string, Assignment>();
  private readonly materials: MemoryMaterials;
  private organizerRuns = 0;
  constructor(
    private readonly history: MemoryHistory,
    private readonly selected: MemorySelection,
    private readonly sync: MemorySync | undefined,
    private readonly saveChanges: () => Promise<void>,
  ) {
    this.materials = new MemoryMaterials(
      history.context,
      history.config,
      selected,
    );
  }
  private assignments(tasks: unknown): Map<string, Assignment> {
    if (this.tasks.size || !Array.isArray(tasks))
      throw new Error('Lead must assign calls exactly once.');
    const plan = new Map<string, Assignment>();
    const uncovered = new Set(this.selected.keys());
    for (const raw of tasks) {
      const task = object(raw);
      const id = string(task.id);
      if (plan.has(id)) throw new Error('Duplicate Analyzer task: ' + id);
      const seen = new Set<string>();
      const refs = (values: unknown, field: string): string[] => {
        if (!Array.isArray(values))
          throw new Error('Expected ' + id + '.' + field);
        return values.map((value) => {
          const ref = object(value);
          const callId = string(ref.callId);
          if (
            ref.origin !== this.history.context.experimentId ||
            !this.selected.has(callId)
          )
            throw new Error(
              id +
                '.' +
                field +
                ': copy an origin and callId pair from this batch. Unknown pair: ' +
                String(ref.origin) +
                '/' +
                callId,
            );
          if (seen.has(callId))
            throw new Error(
              id +
                ': include ' +
                callId +
                ' only once across calls and compare.',
            );
          seen.add(callId);
          return callId;
        });
      };
      const calls = refs(task.calls, 'calls');
      if (!calls.length) throw new Error('Assign at least one call to ' + id);
      if (task.compare !== undefined) refs(task.compare, 'compare');
      for (const callId of calls) uncovered.delete(callId);
      plan.set(id, { task, calls });
    }
    if (uncovered.size)
      throw new Error(
        'Assign these IDs in calls, not just compare: ' +
          [...uncovered].join(', '),
      );
    return plan;
  }
  private checkReview(
    tools: MemoryTools,
    role: MemoryStage['role'],
    assigned: string[],
    result: JsonObject,
  ): void {
    if (result.reviewed !== true) return;
    if (tools.failedWrite)
      throw new Error('Unconfirmed Memory write: ' + tools.failedWrite);
    if (role === 'analyzer') {
      const missing = assigned.filter((id) => !tools.evidenceReady.has(id));
      if (missing.length)
        throw new Error(
          'List materials for each call and obtain a material path for each nonempty list. Missing review: ' +
            missing.join(', '),
        );
    }
    if (role === 'organizer') {
      const pending = [
        ...(assigned.length ? this.conflicts.keys() : []),
        ...(this.sync?.conflicts.keys() ?? []),
      ];
      if (pending.length)
        throw new Error(
          'Read and resolve these conflicts or explain the incomplete review with reviewed=false: ' +
            pending.join(', '),
        );
    }
  }
  private async settle(
    context: RuntimeContext,
    reason?: string,
    localReason?: string,
  ): Promise<void> {
    const decisions: MemoryCallResult[] = [];
    for (const [id, source] of this.selected) {
      context.signal.throwIfAborted();
      const owners = [...this.tasks].filter(([, task]) =>
        task.calls.includes(id),
      );
      const incomplete = owners.some(([, task]) => !task.report);
      const conflicting = owners.some(([key]) =>
        [...this.conflicts.values()].some(
          (conflict) => conflict.taskId === key,
        ),
      );
      const unfinished = owners.flatMap(([, task]) =>
        task.report?.reviewed === false ? [string(task.report.report)] : [],
      );
      let message = unfinished.join(' ') || reason;
      if (!owners.length) message ??= 'Lead did not assign this call.';
      if (incomplete) message ??= 'Not all assigned reviews completed.';
      if (conflicting)
        message ??= localReason ?? 'Unresolved local write conflict.';
      decisions.push({
        origin: context.experimentId,
        callId: id,
        fingerprint: source.fingerprint,
        status: message ? 'pending' : 'processed',
        reason:
          message ??
          owners.map(([, task]) => String(task.report!.report)).join(' '),
      });
    }
    // Graph edits survive an interrupted review. Only the completion flags share a transaction.
    if (this.changes.length) await this.saveChanges();
    const eligible = decisions
      .filter((item) => item.status === 'processed')
      .map((item) => item.callId);
    const errors = await this.history.complete(this.selected, eligible);
    for (const result of decisions) {
      const error = errors.get(result.callId);
      this.results.set(
        result.callId,
        error ? { ...result, status: 'pending', reason: error } : result,
      );
    }
  }
  async runPolicy(
    context: RuntimeContext,
    policyRef: string,
    invoke: InvokeStage,
  ): Promise<MemoryOutput> {
    const { config, lib } = this.history;
    if (config.policy?.id !== policyRef)
      throw new Error('Memory Policy does not match the locked definition.');
    const policy = new Policy(config.policy, {
      contracts: {
        contract(id) {
          if (id !== memoryStageContract.id)
            throw new Error('Unexpected Memory stage contract.');
          return memoryStageContract;
        },
      },
    });
    const calls = [...this.selected.values()].map((item) => item.summary);
    const projects = new Map<boolean, Promise<string>>();
    const replayKey = digest({
      library: config.library,
      config: config.digest,
      sources: [...this.selected.values()].map(({ callId, fingerprint }) => [
        callId,
        fingerprint,
      ]),
    });
    let reconciliation: JsonObject = {
      reviewed: false,
      report: 'Missing Organizer result.',
    };
    const stage = async (
      role: MemoryStage['role'],
      taskId: string,
      request: JsonObject,
      assigned: string[] = [],
    ): Promise<JsonObject> => {
      const tools = new MemoryTools({
        role,
        replayKey,
        lib,
        config,
        work: {
          taskId,
          materials: this.materials,
          changes: this.changes,
          conflicts: this.conflicts,
          sync: this.sync,
          verify: (ids) =>
            this.history.verify(this.selected, new Set([...assigned, ...ids])),
        },
      });
      try {
        const output = await invoke({
          role,
          request,
          validateResult: (result) => {
            if (role === 'lead') this.assignments(result.tasks);
            else this.checkReview(tools, role, assigned, result);
          },
          cwd: await memoryProject(context, tools, projects),
          tools: tools.tools,
          context: context.extend({
            [runtimeTools]: tools,
            memory: undefined,
          }),
        });
        // Reconcile restored receipts and custom stage implementations too.
        if (role !== 'lead') this.checkReview(tools, role, assigned, output);
        return output;
      } catch (error) {
        checkMemoryFailure(context, error);
        if (role === 'lead') throw error;
        const report = errorText(error);
        this.warnings.push(role + ': ' + report);
        return { reviewed: false, report };
      } finally {
        if (tools.failedWrite)
          this.warnings.push(
            role + ': Unconfirmed Memory write: ' + tools.failedWrite,
          );
      }
    };
    const organize = async (
      reports: JsonObject[],
      sharedOnly = false,
    ): Promise<JsonObject> => {
      const shared = [...(this.sync?.conflicts.values() ?? [])].map(
        ({ ref, reason }) => ({ ref, reason }),
      );
      if (!shared.length && (sharedOnly || !calls.length))
        return { reviewed: true, report: 'No shared conflicts.' };
      const report = await stage(
        'organizer',
        'organizer-' + ++this.organizerRuns,
        {
          reports,
          changes: sharedOnly ? [] : this.changes,
          localConflicts: sharedOnly
            ? []
            : [...this.conflicts.values()].map((c) => ({ ...c })),
          sharedConflicts: shared,
        },
        sharedOnly ? [] : [...this.selected.keys()],
      );
      if (!sharedOnly) reconciliation = report;
      if (report.reviewed === false) this.warnings.push(String(report.report));
      return report;
    };
    let reason: string | undefined;
    let localReason: string | undefined;
    try {
      if (calls.length) {
        await policy.execute({
          input: { origin: context.experimentId, library: config.library },
          application: {},
          context,
          // Agent calls, graph changes and per-call outcomes are journaled independently.
          async checkpoint() {},
          invoke: async (_binding, payload) => {
            const input = object(payload);
            switch (input.role) {
              case 'lead': {
                const output = await stage('lead', 'lead', { calls });
                this.tasks = this.assignments(output.tasks);
                return output;
              }
              case 'analyzer': {
                const task = object(input.task),
                  id = string(task.id);
                const assignment = this.tasks.get(id);
                if (
                  !assignment ||
                  assignment.report ||
                  digest(assignment.task) !== digest(task)
                )
                  throw new Error('Invalid Analyzer assignment.');
                const result = await stage(
                  'analyzer',
                  id,
                  { task },
                  assignment.calls,
                );
                assignment.report = result;
                return { id, ...result };
              }
              case 'organizer':
                return organize(
                  [...this.tasks.values()].map(({ task, report }) => ({
                    task,
                    report: report ?? null,
                  })),
                );
              default:
                throw new Error('Unknown Memory Policy role.');
            }
          },
        });
      } else if (this.sync?.conflicts.size) await organize([], true);
      if (calls.length && reconciliation.reviewed !== true) {
        // Unresolved task conflicts block their owners. Shared conflicts
        // block publication independently of local review completion.
        const report = string(reconciliation.report);
        if (
          this.conflicts.size &&
          [...this.conflicts.values()].every((entry) =>
            this.tasks.has(entry.taskId),
          )
        )
          localReason = report;
        else if (!this.sync?.conflicts.size) reason = report;
      }
    } catch (error) {
      checkMemoryFailure(context, error);
      reason = errorText(error);
      this.warnings.push(reason);
    }
    await this.settle(context, reason, localReason);
    if (this.sync) {
      try {
        this.syncStatus = await this.sync.publish(async () => {
          await organize([], true);
        });
      } catch (error) {
        checkMemoryFailure(context, error);
        this.syncStatus = 'failed';
        this.warnings.push(errorText(error));
      }
      if (this.sync.conflicts.size)
        this.warnings.push('Unresolved shared conflicts. Push paused.');
      this.warnings.push(...this.sync.warnings);
    }
    const results = [...this.results.values()];
    const processedRefs = results
      .filter((r) => r.status === 'processed')
      .map(({ origin, callId }) => ({ origin, callId }));
    const pending = results.length - processedRefs.length;
    return {
      results,
      processedRefs,
      warnings: this.warnings,
      status: pending
        ? 'failed'
        : this.changes.length
          ? 'updated'
          : calls.length || this.organizerRuns
            ? 'no-change'
            : 'skipped',
      reason:
        processedRefs.length +
        ' processed, ' +
        pending +
        ' pending, ' +
        this.changes.length +
        ' changes.',
    };
  }
}
