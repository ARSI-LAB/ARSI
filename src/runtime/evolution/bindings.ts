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
  JsonObject,
  RuntimeContext,
} from '../../contracts/index.js';
import { runtimeEvolutionKinds } from '../../contracts/runtime-evolution.js';
import { object } from '../../shared/json.js';
import type { ReadScope } from './session-reader.js';
import { isTextOnlyAgent } from '../loaders/agent-binding.js';
import type { Recipe } from '../loaders/recipe.js';
import type { ManagedEvents } from '../services/events.js';
import { MemoryDelivery } from './memory-delivery.js';
import type { MemoryConfig, ReflectionConfig } from './schema.js';
import { evolutionAgentBinding } from './validation.js';

export function isEvolutionBinding(name: string): boolean {
  return name === '_memory' || name === '_reflection';
}

/** Only the consolidation plugin receives the scoped stage runner, never its child Agents. */
export function scopeEvolutionCall(context: RuntimeContext): RuntimeContext {
  return context.bindingId === '_memory'
    ? context
    : context.extend({ memory: undefined });
}

export function experimentBindings(
  recipe: Recipe,
  modules: { memory?: MemoryConfig; reflection?: ReflectionConfig } = recipe,
): Record<string, Binding> {
  const bindings: Record<string, Binding> = Object.fromEntries(
    Object.entries(recipe.bindings).map(([name, binding]) => [
      name,
      binding.toJSON(),
    ]),
  );
  for (const kind of runtimeEvolutionKinds) {
    const module = modules[kind];
    if (!module) continue;
    if (module.agentBinding)
      bindings[evolutionAgentBinding] ??= module.agentBinding;
    bindings['_' + kind] = { plugin: module.plugin, config: module.config };
  }
  return bindings;
}

/** Cleanup can still be needed for an earlier definition that cannot be resumed. */
export function* savedEvolutionBindings(
  definition: JsonObject,
  current: boolean,
): Generator<[string, JsonObject]> {
  if (!current) {
    if (definition.reflection) {
      const implementation = object(
        object(definition.reflection).implementation,
      );
      yield [
        '_reflection',
        { plugin: implementation.ref, config: implementation.config },
      ];
    }
    return;
  }
  for (const kind of runtimeEvolutionKinds) {
    if (!definition[kind]) continue;
    const module = object(definition[kind]);
    yield ['_' + kind, module];
    if (module.agentBinding)
      yield [evolutionAgentBinding, object(module.agentBinding)];
  }
}

export function prepareEvolutionAgents(
  recipe: Recipe,
  bindings: Readonly<Record<string, Binding>>,
  events: ManagedEvents,
  root: () => RuntimeContext,
  scope: (path: string) => ReadScope,
): { preparation?: MemoryDelivery } {
  if (!recipe.memory) return {};
  const delivery = new MemoryDelivery(
    recipe.memory,
    recipe.evidenceDataset,
    root,
    scope,
  );
  const hook = events.prepare('_memoryDelivery', 'last');
  hook.event.on('rsi/before-agent-invoke', (event, next) =>
    isTextOnlyAgent(bindings[event.agentRef])
      ? next()
      : delivery.prepare(event, next),
  );
  events.activate(hook);
  return { preparation: delivery };
}
