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
  MemoryInput,
  MemoryOutput,
  MemoryRuntime,
  MemoryStage,
  RuntimeContext,
} from '../../contracts/index.js';
import { memoryStageContract } from '../../contracts/plugin-types/memory.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { Policy } from '../policy/policy.js';
import { runtimeTools } from '../services/agent-execution/runtime-tools.js';
import { MemoryBindingError } from '../storage/memory-git.js';
import { PersistenceError } from '../storage/persistence-error.js';
import { CandidateSnapshots } from './candidate-snapshots.js';
import { MemoryTools } from './memory-tools.js';
import { memoryProject } from './memory-project.js';
import { memoryProjection } from './memory-visibility.js';
import { GlobalReader } from './global-reader.js';
import type { SessionReader } from './session-reader.js';
import { checkFinding, objects, organize } from './memory-publication.js';
import { MemoryBudget } from './memory-meter.js';
import type { EvolutionCycle } from './runner.js';

type InvokeStage = Parameters<MemoryRuntime['runPolicy']>[2];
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

function assignments(
  result: JsonObject,
  reader: SessionReader,
): Map<string, JsonObject> {
  const plan = new Map<string, JsonObject>();
  for (const task of objects(result.tasks, 'tasks')) {
    const id = string(task.id),
      sessions = strings(task.sessions);
    if (!id.trim() || plan.has(id))
      throw new Error('Invalid or duplicate Analyzer task ID: ' + id);
    if (
      !string(task.question).trim() ||
      !sessions.length ||
      sessions.some((s) => !reader.sessions.has(s))
    )
      throw new Error('Expected a question and visible Sessions: ' + id);
    plan.set(id, task);
  }
  return plan;
}

export class Dreaming implements MemoryRuntime {
  readonly stages: JsonObject[];
  readonly budget: MemoryBudget;
  draft?: JsonObject;
  output?: MemoryOutput;

  constructor(
    private readonly reader: SessionReader,
    private readonly cycle: EvolutionCycle,
    private readonly input: MemoryInput,
    private readonly base: string | null,
    used: number,
  ) {
    const { prior } = cycle;
    this.stages = objects(prior?.stages ?? [], 'stages');
    this.budget = new MemoryBudget(
      reader.history.config.budget.tokens,
      Math.max(used, Number(prior?.knownTokens ?? 0)),
      Number(prior?.unknownRounds ?? 0),
      prior &&
      used <= Number(prior.knownTokens ?? 0) &&
      typeof prior.cachedInputTokens === 'number'
        ? prior.cachedInputTokens
        : undefined,
    );
    if (prior?.draft) this.draft = object(prior.draft);
  }
  stats(): JsonObject {
    return {
      knownTokens: this.budget.used,
      unknownRounds: this.budget.unknownRounds,
      cachedInputTokens: this.budget.cached,
      uncachedTokens: this.budget.uncached,
    };
  }
  async runPolicy(
    context: RuntimeContext,
    policyRef: string,
    invoke: InvokeStage,
  ): Promise<MemoryOutput> {
    const { reader, cycle, budget, base } = this;
    const { config, lib } = reader.history;
    if (config.policy?.id !== policyRef)
      throw new Error('Memory Policy does not match the locked definition.');
    let policy: Policy;
    if (config.policy.source) {
      const { Registry } = await import('../registry/index.js');
      const { restoreStrategyDirectory } = await import(
        '../loaders/strategy-directory.js'
      );
      const registry = new Registry();
      registry.registerContract(memoryStageContract);
      const source = object(config.policy.source);
      try {
        const loaded = await restoreStrategyDirectory(
          {
            request: string(source.request),
            manifest: object(source.manifest),
          },
          registry,
          context.dataDirectory,
        );
        policy = loaded.policy;
        await loaded.registry.dispose();
        if (policy.id !== policyRef)
          throw new Error('Memory Policy identity changed');
      } finally {
        await registry.dispose();
      }
    } else
      policy = new Policy(config.policy, {
        contracts: {
          contract(id) {
            if (id !== memoryStageContract.id)
              throw new Error('Unexpected Memory stage contract');
            return memoryStageContract;
          },
        },
      });
    const global = await GlobalReader.open(reader.history.context, config);
    const current = await GlobalReader.open(
      reader.history.context,
      config,
      base,
    );
    const snapshots = new CandidateSnapshots(reader.history);
    const findings: JsonObject[] = [];
    let tasks: Map<string, JsonObject> | undefined;
    const analyzed = new Set<string>();
    let organized = false;
    let project: Promise<string> | undefined;
    let publication: JsonObject | undefined;
    let reason = 'No new findings.';
    const updatedAt =
      typeof cycle.prior?.startedAt === 'string'
        ? cycle.prior.startedAt
        : new Date().toISOString();
    const stage = async (
      role: MemoryStage['role'],
      taskId: string,
      request: JsonObject,
      view = reader,
    ): Promise<JsonObject> => {
      cycle.assertScope();
      budget.check();
      const key = digest({
        run: cycle.identity,
        role,
        taskId,
        request,
        snapshot: reader.sourceSnapshot,
      });
      const tools = new MemoryTools(
        view,
        role === 'organizer' ? current : global,
        'independent',
        key,
        undefined,
        budget,
      );
      const validate = async (result: JsonObject): Promise<void> => {
        if (role === 'organizer') {
          if (digest(result) !== digest(memoryProjection(result, 'training')))
            throw new Error('Remove private data from the directory');
          organize(lib.snapshot(base), result, findings, updatedAt);
          return;
        }
        if (role === 'lead') assignments(result, reader);
        for (const item of objects(result.findings, 'findings')) {
          checkFinding(item);
          for (const id of strings(item.evidence)) await tools.evidence(id);
        }
      };
      const prior = this.stages.find(
        (stage) => stage.role === role && stage.taskId === taskId,
      );
      let output: JsonObject;
      if (prior) {
        if (prior.key !== key)
          throw new Error('Changed Memory stage request on replay');
        tools.restoreReceipt(object(prior.receipt));
        output = object(prior.output);
      } else {
        project ??= memoryProject(context);
        output = await invoke({
          role,
          request,
          validateResult: validate,
          cwd: await project,
          tools: tools.tools,
          context: context.extend({ [runtimeTools]: tools, memory: undefined }),
        });
      }
      cycle.assertScope();
      await validate(output);
      if (!prior) {
        this.stages.push({
          key,
          taskId,
          role,
          output,
          receipt: tools.checkpoint(),
        });
        await cycle.save('prepared', {
          stages: structuredClone(this.stages),
          ...this.stats(),
        });
      }
      budget.check();
      if (role !== 'organizer') {
        for (const finding of objects(output.findings, 'findings')) {
          const refs: string[] = [];
          for (const id of strings(finding.evidence)) {
            const evidence = await tools.evidence(id, snapshots);
            refs.push(lib.saveMaterial(evidence, config.maxMaterialBytes));
          }
          const record = { ...finding, evidence: refs };
          const id = 'finding-' + digest(record).slice(0, 16);
          if (!findings.some((f) => f.id === id))
            findings.push({ ...record, id });
        }
      }
      return output;
    };

    await policy.execute({
      input: { origin: context.experimentId, library: config.library },
      application: {},
      context,
      async checkpoint() {},
      invoke: async (_binding, payload) => {
        if (policy.requirements[_binding]?.id !== memoryStageContract.id)
          throw new Error('Unexpected Memory binding');
        const input = object(payload);
        if (input.role === 'lead') {
          if (tasks) throw new Error('Duplicate Lead');
          const result = await stage('lead', 'lead', {
            overview: this.input.overview,
            visibleSessions: reader.sessions.size,
          });
          tasks = assignments(result, reader);
          return result;
        }
        if (!tasks) throw new Error('Memory requires a Lead plan');
        if (input.role === 'analyzer') {
          const task = object(input.task),
            id = string(task.id);
          if (
            !tasks.has(id) ||
            analyzed.has(id) ||
            digest(tasks.get(id)) !== digest(task)
          )
            throw new Error('Invalid Analyzer task');
          analyzed.add(id);
          return stage(
            'analyzer',
            id,
            { task },
            reader.restrict(strings(task.sessions)),
          );
        }
        if (
          input.role !== 'organizer' ||
          organized ||
          analyzed.size !== tasks.size
        )
          throw new Error('Invalid Organizer dispatch');
        organized = true;
        if (!findings.length) return {};
        const result = await stage('organizer', 'organizer', { findings });
        reason = string(result.report);
        const before = lib.snapshot(base);
        const after = organize(before, result, findings, updatedAt);
        if (digest(after) !== digest(before))
          publication = { base, report: result, findings, updatedAt };
        return result;
      },
    });
    if (
      !tasks ||
      analyzed.size !== tasks.size ||
      (findings.length && !organized)
    )
      throw new Error('Incomplete Dreaming Policy');
    const output: MemoryOutput = {
      status: publication ? 'updated' : 'no-change',
      reason,
      taskCount: tasks.size,
      findingCount: findings.length,
      globalMemoryVersion: base,
    };
    this.draft = publication;
    this.output = output;
    await cycle.save('prepared', {
      draft: publication ?? null,
      proposal: output,
      ...this.stats(),
    });
    return output;
  }
}
