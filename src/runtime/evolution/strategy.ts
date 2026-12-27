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
  FactStore,
  FileTreeFile,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import {
  runtimeEvolutionTriggerSchema,
  type RuntimeEvolutionKind,
  type RuntimeEvolutionTrigger,
  type StrategyPermissions,
} from '../../contracts/runtime-evolution.js';
import {
  canonical,
  digest,
  object,
  string,
  unknownKeys,
} from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { parseConfig } from '../../shared/schema.js';
import {
  PolicyContinuation,
  policyBody,
  type PolicySwitch,
} from '../policy/continuation.js';
import type { Policy } from '../policy/policy.js';
import type { MemoryConfig, ReflectionConfig } from './schema.js';
import { compileTrigger } from './trigger.js';

export function strategyRevisionRef(
  parentRef: string,
  after: string,
  evolutionId: string,
  transition: JsonValue,
  triggers: JsonValue,
): string {
  return (
    'revision-' +
    digest({ parentRef, after, evolutionId, transition, triggers })
  );
}

const kinds = ['memory', 'reflection'] as const;
type Triggers = Partial<Record<RuntimeEvolutionKind, RuntimeEvolutionTrigger>>;
type Rules = { memory?: MemoryConfig; reflection: ReflectionConfig };
export interface PreparedStrategy {
  change: PolicySwitch;
  triggers: Triggers;
  rollback?: JsonObject;
  changed: boolean;
}
export interface StrategyDraft {
  id: string;
  files: FileTreeFile[];
  allowed: string[];
  check(
    files: Map<string, FileTreeFile>,
    plugins?: JsonObject,
  ): PreparedStrategy;
}

function file(path: string, value: JsonValue): FileTreeFile {
  return textFile(path + '.json', JSON.stringify(value, null, 2) + '\n');
}

function textFile(path: string, text: string): FileTreeFile {
  return {
    path: 'policy/' + path,
    mode: process.platform === 'win32' ? 0o666 : 0o644,
    base64: Buffer.from(text).toString('base64'),
  };
}

function readText(files: Map<string, FileTreeFile>, path: string): string {
  const entry = files.get(path);
  if (!entry) throw new Error('Missing Policy file ' + path);
  return new TextDecoder('utf-8', { fatal: true }).decode(
    Buffer.from(entry.base64, 'base64'),
  );
}

function read(files: Map<string, FileTreeFile>, path: string): JsonObject {
  return object(JSON.parse(readText(files, path)), path);
}

function checkRules(policy: Policy, rules: Rules, raw: JsonObject): Triggers {
  const triggers: Triggers = {};
  unknownKeys(
    raw,
    kinds.filter((k) => rules[k]),
    'triggers',
  );
  for (const kind of kinds) {
    const config = rules[kind];
    if (!config) continue;
    const trigger = parseConfig<Partial<RuntimeEvolutionTrigger>>(
      runtimeEvolutionTriggerSchema,
      raw[kind],
      kind + '.trigger',
    );
    triggers[kind] = compileTrigger(kind, trigger, policy.flowIndex);
    const locations = new Set(
      policy.flowIndex.locations.map((item) => item.location),
    );
    for (const path of [
      ...(config.observe.steps ?? []),
      ...(config.observe.excludeSteps ?? []),
    ])
      if (!locations.has(path))
        throw new Error(kind + ' evidence filter target is missing: ' + path);
  }
  return triggers;
}

export function triggerSnapshot(
  memory?: MemoryConfig,
  reflection?: ReflectionConfig,
): Triggers {
  return {
    ...(memory ? { memory: memory.trigger } : {}),
    ...(reflection ? { reflection: reflection.trigger } : {}),
  };
}

/** One session per experiment. Rule changes are applied after both subscribers finish the old boundary. */
export class StrategyEvolution {
  readonly progress = new PolicyContinuation((key) => this.apply(key));
  private readonly generations: Partial<Record<RuntimeEvolutionKind, string>> =
    {};
  private readonly switches = new Map<
    string,
    { ref: string; triggers: Triggers }
  >();
  private triggers: Triggers;

  constructor(
    private readonly initial: Policy,
    private readonly rules: Rules,
    private readonly permissions: StrategyPermissions,
  ) {
    this.triggers = triggerSnapshot(rules.memory, rules.reflection);
  }

  get snapshot(): JsonObject {
    return { body: this.progress.body, triggers: this.triggers };
  }
  trigger(kind: RuntimeEvolutionKind): RuntimeEvolutionTrigger | undefined {
    return this.triggers[kind];
  }
  generation(kind: RuntimeEvolutionKind): string | undefined {
    return this.generations[kind];
  }

  private apply(key: string): void {
    const entry = this.switches.get(key)!;
    for (const kind of kinds)
      if (
        canonical(this.triggers[kind] ?? null) !==
        canonical(entry.triggers[kind] ?? null)
      )
        this.generations[kind] = entry.ref;
    this.triggers = entry.triggers;
  }

  schedule(
    ref: string,
    record: JsonObject,
    triggers: Triggers,
    live?: PolicySwitch,
  ): void {
    const key = string(object(record.boundary).key);
    this.switches.set(key, { ref, triggers });
    if (live) this.progress.publish(live);
    else this.progress.restore(record);
  }

  restore(revision: JsonObject): void {
    const transition = checkedTransition(revision);
    const snapshot = object(revision.strategy);
    const triggers: Triggers = {};
    for (const kind of kinds) {
      if (!this.rules[kind]) continue;
      triggers[kind] = parseConfig<RuntimeEvolutionTrigger>(
        { ...runtimeEvolutionTriggerSchema, required: ['on', 'every'] },
        object(snapshot.triggers)[kind],
        kind + '.trigger',
      );
    }
    this.schedule(string(revision.ref), transition, triggers);
  }

  prepareSaved(revision: JsonObject): PreparedStrategy {
    const transition = object(revision.transition);
    if (
      revision.ref !==
      strategyRevisionRef(
        string(revision.parentRef),
        string(revision.resourceRef),
        string(revision.evolutionId),
        transition,
        object(object(revision.strategy).triggers),
      )
    )
      throw new Error('Stale Policy activation');
    const change = this.progress.prepare(
      this.progress.draft(object(transition.body), object(transition.cuts)),
      transition.rollback === true,
      object(transition.added),
      object(transition.plugins ?? {}),
    );
    if (canonical(change.record) !== canonical(transition))
      throw new Error('Stale Policy activation');
    return {
      change,
      changed: true,
      triggers: checkRules(
        change.policy,
        this.rules,
        object(object(revision.strategy).triggers),
      ),
    };
  }

  workspace(
    parent: JsonObject,
    history: Map<string, JsonObject>,
    evidenceRef: string | null,
  ): StrategyDraft {
    const draft = this.progress.draft();
    const { policy, state, triggers } = this.permissions;
    const base = {
      parent: parent.ref!,
      boundary: this.progress.boundary,
      permissions: this.permissions,
      ...(this.rules.reflection.plugins
        ? { plugins: this.rules.reflection.plugins }
        : {}),
      evidenceRef,
    };
    const id = digest(base);
    const files: FileTreeFile[] = [];
    const ts = typeof draft.source === 'string';
    if (policy && ts) files.push(textFile('policy.ts', string(draft.source)));
    else if (policy)
      files.push(file('flow', { steps: draft.steps!, output: draft.output! }));
    if (state)
      files.push(
        file('state', {
          state_schema: draft.state_schema!,
          state: draft.state!,
        }),
      );
    if (triggers)
      files.push(
        file(
          'triggers',
          Object.fromEntries(
            triggers.map((kind) => [kind, this.triggers[kind]!]),
          ),
        ),
      );
    if (history.size) files.push(file('restore', { revisionRef: null }));
    const allowed = files.map((item) => item.path);
    const guide = policy && ts && this.rules.reflection.policyGuide;
    if (guide) files.push(textFile('typescript-policy.md', guide));
    files.push(
      file('inspect', {
        ...base,
        draftId: id,
        scopes: this.progress.inspectScopes(),
        history: [...history.keys()],
        requirements: Object.fromEntries(
          Object.entries(this.initial.requirements).map(([key, value]) => [
            key,
            value.id,
          ]),
        ),
        ...(policy && ts
          ? {
              ...(guide
                ? { guide: 'candidate/policy/typescript-policy.md' }
                : {}),
              contracts: Object.fromEntries(
                Object.entries(this.initial.requirements).map(
                  ([name, contract]) => [
                    name,
                    {
                      input: contract.input_schema,
                      output: contract.output_schema,
                    },
                  ],
                ),
              ),
            }
          : {}),
        stateFields: Object.keys(
          object(object(draft.state_schema).properties ?? {}),
        ),
      }),
    );
    return {
      id,
      files,
      allowed,
      check: (updated, plugins = {}) => {
        for (const entry of files) {
          const next = updated.get(entry.path);
          if (
            !next ||
            next.mode !== entry.mode ||
            (!allowed.includes(entry.path) && next.base64 !== entry.base64)
          )
            throw new Error('Unauthorized Policy change at ' + entry.path);
        }
        let rollback: JsonObject | undefined;
        if (history.size) {
          const request = read(updated, 'policy/restore.json');
          unknownKeys(request, ['revisionRef'], 'restore');
          if (request.revisionRef !== null) {
            rollback = history.get(string(request.revisionRef));
            if (!rollback)
              throw new Error('Unknown or uncommitted rollback target');
            if (
              files.some(
                (entry) =>
                  entry.path !== 'policy/restore.json' &&
                  updated.get(entry.path)?.base64 !== entry.base64,
              )
            )
              throw new Error('Rollback cannot include other Policy edits');
          }
        }
        const body = structuredClone(draft);
        const proposed: JsonObject = { ...this.triggers };
        if (policy && ts) {
          body.source = readText(updated, 'policy/policy.ts');
        } else if (policy) {
          const flow = read(updated, 'policy/flow.json');
          unknownKeys(flow, ['steps', 'output'], 'flow');
          if (!Object.hasOwn(flow, 'steps') || !Object.hasOwn(flow, 'output'))
            throw new Error('Incomplete Policy flow');
          Object.assign(body, flow);
        }
        if (state) {
          const additions = read(updated, 'policy/state.json');
          unknownKeys(additions, ['state_schema', 'state'], 'state');
          if (!additions.state_schema || !additions.state)
            throw new Error('Incomplete State declaration');
          Object.assign(body, additions);
        }
        if (triggers) {
          const proposedRules = read(updated, 'policy/triggers.json');
          unknownKeys(proposedRules, triggers, 'triggers');
          for (const kind of triggers) {
            if (!proposedRules[kind])
              throw new Error('Missing trigger for ' + kind);
            proposed[kind] = proposedRules[kind]!;
          }
        }
        const target = rollback ? object(rollback.strategy) : undefined;
        const change = this.progress.prepare(
          target ? this.progress.draft(object(target.body)) : body,
          !!target,
          undefined,
          rollback
            ? object(object(rollback.transition ?? {}).plugins ?? {})
            : plugins,
        );
        const next = checkRules(
          change.policy,
          this.rules,
          target ? object(target.triggers) : proposed,
        );
        const changed =
          canonical(this.snapshot) !==
          canonical({ body: policyBody(change.policy), triggers: next });
        return { change, triggers: next, changed, rollback };
      },
    };
  }
}

function checkedTransition(revision: JsonObject): JsonObject {
  const transition = object(revision.transition);
  const snapshot = object(revision.strategy);
  if (
    revision.ref !==
      strategyRevisionRef(
        string(revision.parentRef),
        string(revision.resourceRef),
        string(revision.evolutionId),
        transition,
        object(snapshot.triggers),
      ) ||
    canonical(snapshot.body) !== canonical(transition.body)
  )
    throw new Error('Policy activation and revision differ');
  return transition;
}

/** A checkpoint projection reads only committed definitions. Initialization has already happened. */
export async function projectionTransitions(
  facts: FactStore,
  experimentId: string,
): Promise<JsonObject[]> {
  const activation = await optionalFact(facts, 'activations', experimentId);
  let ref = activation?.reflectionRevisionRef;
  const transitions: JsonObject[] = [];
  const seen = new Set<string>();
  while (typeof ref === 'string') {
    const revision = await facts.read('revisions', ref);
    if (
      seen.has(ref) ||
      revision.experimentId !== experimentId ||
      revision.ref !== ref
    )
      throw new Error('Invalid Policy projection history');
    seen.add(ref);
    if (revision.transition && !revision.repairId)
      transitions.push(checkedTransition(revision));
    ref = revision.parentRef;
  }
  return transitions.reverse();
}
