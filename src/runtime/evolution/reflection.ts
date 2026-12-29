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

import type { RuntimeContext, JsonObject } from '../../contracts/index.js';
import { digest, object, string } from '../../shared/json.js';
import { errorText } from '../../shared/errors.js';
import { testStrategy } from '../loaders/strategy-directory.js';
import { strategyLayout } from '../loaders/strategy-files.js';
import type {
  StrategyHead,
  StrategySnapshot,
} from '../policy/strategy-head.js';
import { PersistenceError } from '../storage/persistence-error.js';
import { runEvolutionCycle, type CycleOptions } from './runner.js';
import type { RuntimeEvolutionResult } from './records.js';
import type { ReflectionConfig } from './schema.js';
import { diff, type StrategyRevisions } from './strategy-revisions.js';

const tools = [
  ['testStrategy', 'Run the checked Strategy tests in a temporary copy.'],
  ['diffStrategy', 'Show files changed in the current Strategy draft.'],
  [
    'checkStrategy',
    'Check the current TypeScript, imports, bindings, configuration and edit permissions.',
  ],
  [
    'submitStrategy',
    'Seal exactly the last successfully checked draft as a pending revision.',
  ],
].map(([name, description]) => ({
  name: name!,
  description: description!,
  inputSchema: { type: 'object', additionalProperties: false },
}));

export function reflect(
  options: CycleOptions & { config: ReflectionConfig },
  head: StrategyHead,
  revisions: StrategyRevisions,
  snapshot: StrategySnapshot,
): Promise<RuntimeEvolutionResult> {
  const { context, config } = options;
  return runEvolutionCycle(options, 'reflection', {
    async includes(record) {
      return record.revision === head.active?.revision;
    },
    parentsMatch(record) {
      return record.parentRef === snapshot.revision;
    },
    async execute(cycle) {
      if (head.pending)
        return cycle.finish('skipped', {
          reason: 'Pending revision already exists',
        });
      const evidence = await cycle.evidence();
      if (!evidence.callCount)
        return cycle.finish('skipped', { reason: 'Empty evidence window' });
      const parent = await revisions.read(snapshot);
      const { tree, entry } = strategyLayout(parent);
      const resourceRef = await context.artifacts.putJson(tree);
      const limits = config.permissions ?? {};
      const input = {
        parentRevisionRefs: { strategy: snapshot.revision },
        resourceRef,
        draftId: cycle.identity,
        goal: config.goal,
        evidenceRefs: evidence.ref ? [evidence.ref] : [],
        editConstraints: {
          entry,
          permissions: object(limits),
          completedSessions: snapshot.completed,
        },
      };
      let checked:
        | (Awaited<ReturnType<StrategyRevisions['check']>> & { hash: string })
        | undefined;
      const validate: NonNullable<
        RuntimeContext['validateResourceEdit']
      > = async () => {};
      validate.development = {
        tools,
        async run(
          name,
          _data,
          current,
          signal,
        ): Promise<{ result: JsonObject }> {
          signal.throwIfAborted();
          cycle.assertScope();
          const hash = digest(current);
          if (name === 'diffStrategy')
            return { result: { ok: true, changes: diff(tree, current) } };
          if (name === 'checkStrategy') {
            checked = undefined;
            try {
              const next = await revisions.check(
                parent,
                current,
                limits,
                signal,
              );
              checked = { ...next, hash };
              return {
                result: {
                  ok: true,
                  revision: next.source.manifest.revision!,
                  changes: next.changes,
                },
              };
            } catch (error) {
              signal.throwIfAborted();
              if (error instanceof PersistenceError) throw error;
              return { result: { ok: false, error: errorText(error) } };
            }
          }
          if (
            !checked ||
            checked.hash !== hash ||
            !['testStrategy', 'submitStrategy'].includes(name)
          )
            return {
              result: {
                ok: false,
                error: 'Call checkStrategy on the exact current draft first.',
              },
            };
          if (name === 'testStrategy')
            return { result: await testStrategy(checked.source, signal) };
          const { source, changes } = checked;
          const sourceRef = await context.artifacts.putJson(source.manifest);
          const revision = string(source.manifest.revision);
          cycle.assertScope();
          signal.throwIfAborted();
          await head.submit({
            id: cycle.identity,
            parent: snapshot.revision,
            revision,
            sourceRef,
            changes,
          });
          return { result: { ok: true, revision, changes } };
        },
      };
      await cycle.save('prepared', {
        input,
        resourceRef,
        parentRef: snapshot.revision,
      });
      const result = object(await cycle.invoke(input, validate));
      const pending = readPending(head);
      if (!pending)
        return cycle.finish('no-change', {
          reason:
            result.status === 'proposed'
              ? 'No explicit submitStrategy call'
              : string(result.reason),
        });
      return cycle.finish('submitted', {
        ...pending,
        reason: string(result.reason),
      });
    },
  });
}

function readPending(head: StrategyHead): StrategyHead['pending'] {
  return head.pending;
}
