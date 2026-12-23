import { declaredAgentTools } from '../../shared/agent-delivery.js';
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
  private readonly tasks = new Map<string, Assignment>();
  private readonly materials: MemoryMaterials;
  private organizerRuns = 0;
  constructor(
    private readonly history: MemoryHistory,
    private readonly selected: MemorySelection,
    private readonly sync: MemorySync | undefined,
    private readonly saveDecisions: (
      decisions: MemoryCallResult[],
    ) => Promise<void>,
  ) {
    this.materials = new MemoryMaterials(
      history.context,
      history.config,
      selected,
    );
  }
  private assign(tasks: unknown): void {
    if (this.tasks.size || !Array.isArray(tasks))
      throw new Error('Lead must assign calls exactly once.');
    const ids = (value: unknown): string[] => {
      if (!Array.isArray(value)) throw new Error('Expected assigned calls.');
      return value.map((raw) => {
        const ref = object(raw),
          id = string(ref.callId);
        if (
          ref.origin !== this.history.context.experimentId ||
          !this.selected.has(id)
        )
          throw new Error('Lead assigned a call outside this batch.');
        return id;
      });
    };
    for (const raw of tasks) {
      const task = object(raw),
        id = string(task.id);
      if (this.tasks.has(id)) throw new Error('Duplicate Analyzer task.');
      const calls = ids(task.calls);
      if (!calls.length)
        throw new Error('Assign at least one call to an Analyzer.');
      if (task.compare) ids(task.compare);
      this.tasks.set(id, { task, calls });
    }
  }
  private async settle(
    context: RuntimeContext,
    reason?: string,
  ): Promise<void> {
    const decisions: MemoryCallResult[] = [];
    for (const [id, source] of this.selected) {
      context.signal.throwIfAborted();
      if (this.results.has(id)) continue;
      const owners = [...this.tasks].filter(([, task]) =>
        task.calls.includes(id),
      );
      const incomplete = owners.some(([, task]) => !task.report);
      const conflicting = owners.some(([key]) =>
        [...this.conflicts.values()].some(
          (conflict) => conflict.taskId === key,
        ),
      );
      let message = reason;
      if (!owners.length) message ??= 'Lead did not assign this call.';
      if (incomplete) message ??= 'Not all assigned reviews completed.';
      if (conflicting) message ??= 'Unresolved local write conflict.';
      for (const [, task] of owners)
        if (task.report?.reviewed === false)
          message ??= string(task.report.report);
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
    if (!decisions.length) return;
    // A partial SQLite update must not change the identity of the reviewed batch.
    await this.saveDecisions(decisions);
    for (const decision of decisions) {
      context.signal.throwIfAborted();
      let result = decision;
      if (decision.status === 'processed') {
        try {
          if (!(await this.history.complete(this.selected, decision.callId)))
            result = {
              ...decision,
              status: 'pending',
              reason: 'Processing state changed concurrently.',
            };
        } catch (error) {
          checkMemoryFailure(context, error);
          result = { ...decision, status: 'pending', reason: errorText(error) };
        }
      }
      this.results.set(decision.callId, result);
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
    const cwd = await memoryProject(context);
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
          cwd,
          tools: tools.tools,
          context: context.extend({
            [runtimeTools]: tools,
            [declaredAgentTools]: true,
            memory: undefined,
          }),
        });
        if (tools.failedWrite)
          throw new Error('Unconfirmed Memory write: ' + tools.failedWrite);
        if (
          role === 'analyzer' &&
          assigned.some((id) => !tools.queried.has(id))
        )
          throw new Error('Analyzer did not inspect every assigned call.');
        return output;
      } catch (error) {
        checkMemoryFailure(context, error);
        if (role === 'lead') throw error;
        const report = errorText(error);
        this.warnings.push(role + ': ' + report);
        return { reviewed: false, report };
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
                this.assign(output.tasks);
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
      // Retain graph commits, but confirm the batch's local reconciliation before
      // advancing each call. Publishing to a shared library is independent.
      const reason =
        calls.length && reconciliation.reviewed !== true
          ? 'Organizer did not finish reconciliation. ' +
            String(reconciliation.report)
          : undefined;
      await this.settle(context, reason);
    } catch (error) {
      checkMemoryFailure(context, error);
      this.warnings.push(errorText(error));
      await this.settle(context, errorText(error));
    }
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
