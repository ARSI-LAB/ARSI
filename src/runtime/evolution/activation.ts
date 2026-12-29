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
  Binding,
  EventPipeline,
  JsonObject,
} from '../../contracts/index.js';
import type { Registry } from '../registry/index.js';
import type { Instances } from '../manager/instances.js';
import type { Recipe } from '../loaders/recipe.js';

type PreparedInstance = Awaited<ReturnType<Instances['prepare']>>;
interface RuntimeEvolutionActivationOptions {
  id: string;
  bindings: Record<string, Binding>;
  registry: Registry;
  instances: Instances;
  event: EventPipeline;
  diagnose(event: string, error: unknown): void;
}

export function evolutionSummary(
  recipe: Recipe,
  activation?: RuntimeEvolutionActivation,
): JsonObject {
  return {
    memoryLibrary: recipe.memory?.library ?? null,
    revisionRefs: { ...activation?.revisionRefs },
    strategy: activation?.reflectionRevisionRef ?? null,
  };
}

/** Stage a business graph without routing work until StrategyHead commits the revision. */
export class RuntimeEvolutionActivation {
  private readonly bindingState: Record<string, Binding>;
  readonly revisionRefs: Readonly<JsonObject> = Object.freeze({});
  private reflectionHead: string | null = null;

  constructor(private readonly options: RuntimeEvolutionActivationOptions) {
    this.bindingState = structuredClone(options.bindings);
  }

  get reflectionRevisionRef(): string | null {
    return this.reflectionHead;
  }
  get bindings(): Readonly<Record<string, Binding>> {
    return this.bindingState;
  }

  /** Stage only business instances. The journal owns the commit decision. */
  async prepareStrategy(
    next: Record<string, Binding>,
    revision: string,
    staging: Registry,
  ): Promise<{ publish(): Promise<void>; dispose(): Promise<void> }> {
    const { instances, event, id, registry, diagnose } = this.options;
    const prepared = new Map<string, PreparedInstance>();
    const undo: Array<() => void> = [];
    let committed = false;
    const dispose = async () => {
      if (committed) return;
      for (const rollback of undo.splice(0).reverse()) rollback();
      await Promise.all(
        [...prepared.values()].map((instance) => instances.dispose(instance)),
      );
    };
    try {
      for (const [name, binding] of Object.entries(next)) {
        if (name.startsWith('_')) throw new Error('Reserved binding ' + name);
        if (binding.plugin.startsWith('local.'))
          undo.push(registry.adoptOperation(staging, binding.plugin));
        prepared.set(name, await instances.prepare(name, binding));
      }
    } catch (error) {
      await dispose();
      throw error;
    }
    return {
      dispose,
      publish: async () => {
        if (committed) return;
        committed = true;
        const retired: Promise<PreparedInstance>[] = [];
        const names = new Set([
          ...Object.keys(this.bindingState).filter(
            (name) => !name.startsWith('_'),
          ),
          ...Object.keys(next),
        ]);
        for (const name of names) {
          const instance = prepared.get(name);
          const previous = instance
            ? instances.activate(name, instance)
            : instances.remove(name);
          if (previous) retired.push(previous);
          if (next[name]) {
            this.bindingState[name] = next[name];
          } else {
            delete this.bindingState[name];
          }
        }
        this.reflectionHead = revision;
        await Promise.all(
          retired.map(async (ready) => instances.dispose(await ready)),
        );
        try {
          event.emit('rsi/revision-activated', {
            experimentId: id,
            activationId: revision,
            bindingIds: [...names],
            revisionRefs: Object.fromEntries(
              Object.keys(next).map((k) => [k, revision]),
            ),
          });
        } catch (error) {
          diagnose('rsi/revision-activated', error);
        }
      },
    };
  }
}
