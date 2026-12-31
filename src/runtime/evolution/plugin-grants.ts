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
  PluginRuntime,
  PluginTargets,
  EvolutionScope,
} from '../../contracts/plugin-evolution.js';
import type { ReflectionConfig } from './schema.js';
export type GrantInput = {
  plugins: Record<string, string>;
  runtime?: PluginRuntime;
  scope?: EvolutionScope;
  reflection?: ReflectionConfig;
  official?: string;
  dependencies?: Record<string, string[]>;
  /** Trusted bindings whose contracts make them release authorities. */
  immutableBindings?: readonly string[];
};
export type PluginGrants = {
  edits: PluginTargets;
  immutable: string[];
  canExecute: boolean;
};
export function resolvePluginGrants({
  plugins,
  runtime,
  scope,
  reflection,
  official,
  dependencies,
  immutableBindings,
}: GrantInput): PluginGrants {
  const ceiling = scope?.plugins;
  const edits = reflection?.plugins ?? {};
  const immutable = new Set([
    ...(ceiling?.immutable?.bindings ?? []),
    ...(immutableBindings ?? []),
  ]);
  const frozen = new Set(ceiling?.immutable?.implementations);
  if (official) frozen.add(official);
  for (const name of frozen)
    if (name !== official && !Object.values(plugins).includes(name))
      throw new Error('Unknown immutable implementation ' + name);
  for (const [name, id] of Object.entries(plugins))
    if (frozen.has(id) || name.startsWith('_')) immutable.add(name);
  function known(name: string): void {
    if (!Object.hasOwn(plugins, name))
      throw new Error('Unknown plugin binding ' + name);
  }
  for (const name of immutable) {
    known(name);
    for (const ref of dependencies?.[name] ?? []) immutable.add(ref);
  }
  for (const name of Object.keys(runtime?.bindings ?? {})) known(name);
  for (const grant of [
    ...Object.values(runtime?.bindings ?? {}),
    runtime?.added,
  ])
    for (const name of grant?.invoke ?? [])
      if (!edits.create || name.startsWith('_')) known(name);
  for (const name of [
    ...Object.keys(ceiling?.bindings ?? {}),
    ...Object.keys(edits.bindings ?? {}),
    ...Object.keys(reflection?.targets ?? {}),
  ]) {
    known(name);
    if (immutable.has(name))
      throw new Error('Cannot edit immutable binding ' + name);
    for (const mode of edits.bindings?.[name] ?? [])
      if (!ceiling?.bindings?.[name]?.includes(mode))
        throw new Error('evolutionScope denies ' + mode + ' on ' + name);
  }
  if (edits.create && (!ceiling?.create || !reflection?.strategy?.policy))
    throw new Error(
      'Plugin creation requires evolutionScope.plugins.create and targets.policy',
    );
  if (!runtime && (edits.create || Object.keys(edits.bindings ?? {}).length))
    throw new Error('pluginRuntime required for plugin edits');
  return { edits, immutable: [...immutable].sort(), canExecute: !!runtime };
}
