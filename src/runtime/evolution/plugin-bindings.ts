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
  JsonValue,
  PluginCapabilities,
  PluginContract,
  PluginGrant,
} from '../../contracts/index.js';
import { digest, object, string } from '../../shared/json.js';
export type BindingNode = {
  binding: string;
  plugin: string;
  action: 'add' | 'replace' | 'modify';
  config: JsonObject;
  contract: PluginContract;
  capabilities: PluginCapabilities;
  grant: PluginGrant;
};
type Resolved = { status: 'pending' | 'ready'; dependencies: string[] };
export function forEachInvocation(
  body: JsonObject,
  run: (binding: string, step: JsonObject) => void,
): void {
  function visit(block: JsonValue): void {
    if (!block || typeof block !== 'object' || Array.isArray(block)) return;
    if (block.type === 'invoke' && typeof block.use === 'string')
      run(block.use, block);
    if (Array.isArray(block.steps)) block.steps.forEach(visit);
    if (block.then) visit(block.then);
    if (block.else) visit(block.else);
  }
  visit(body);
}
export function consumers(body: JsonObject): Set<string> {
  const names = new Set<string>();
  forEachInvocation(body, (name) => names.add(name));
  return names;
}
export function resolvePluginBindings(
  nodes: BindingNode[],
  parent: Record<string, PluginContract>,
  phase: 'draft' | 'final',
  used?: Set<string>,
): Record<string, Resolved> {
  const staged = new Map(nodes.map((n) => [n.binding, n]));
  if (staged.size !== nodes.length) throw new Error('Duplicate plugin alias');
  const contracts = new Map<string, string>();
  for (const c of [...Object.values(parent), ...nodes.map((n) => n.contract)]) {
    const hash = digest(c);
    if (contracts.has(c.id) && contracts.get(c.id) !== hash)
      throw new Error('Conflicting contract ' + c.id);
    contracts.set(c.id, hash);
  }
  const result: Record<string, Resolved> = {};
  const resolving = new Set<string>();
  const live = new Set(used);
  function resolve(name: string): Resolved {
    if (resolving.has(name))
      throw new Error('Plugin dependency cycle at ' + name);
    if (Object.hasOwn(result, name)) return result[name]!;
    resolving.add(name);
    const node = staged.get(name)!;
    const { capabilities, config, grant } = node;
    const dependencies: string[] = [];
    let ready = true;
    if (!capabilities.bindings)
      throw new Error('Missing capabilities.bindings on ' + name);
    for (const [key, contract] of Object.entries(capabilities.bindings)) {
      const alias = string(config[key], name + '.config.' + key);
      const service = contract === 'contract.agent' ? 'invokeAgent' : 'invoke';
      if (
        alias.startsWith('_') ||
        ['application', 'reflection', 'watchdog', 'memory'].includes(alias) ||
        !grant.invoke.includes(alias) ||
        !grant.services.includes(service) ||
        !capabilities.services.includes(service)
      )
        throw new Error('Denied dependency ' + name + ' -> ' + alias);
      const target = staged.get(alias);
      const actual =
        target?.contract ??
        (Object.hasOwn(parent, alias) ? parent[alias] : undefined);
      if (actual && actual.id !== contract)
        throw new Error('Wrong contract for ' + alias);
      if (!actual || (target && resolve(alias).status === 'pending'))
        ready = false;
      dependencies.push(alias);
    }
    if (!ready && phase === 'final')
      throw new Error('Unresolved pending dependency for ' + name);
    resolving.delete(name);
    return (result[name] = {
      status: ready ? 'ready' : 'pending',
      dependencies,
    });
  }
  for (const n of nodes) resolve(n.binding);
  for (const name of live)
    for (const target of result[name]?.dependencies ?? []) live.add(target);
  if (used && phase === 'final')
    for (const n of nodes)
      if (n.action === 'add' && !live.has(n.binding))
        throw new Error('Unused binding ' + n.binding);
  return result;
}
export function dependencies(
  config: JsonObject,
  capabilities?: PluginCapabilities,
): string[] {
  const refs = object(capabilities?.bindings ?? {});
  return Object.keys(config)
    .filter((key) => Object.hasOwn(refs, key) || key === 'agentRef')
    .map((key) => string(config[key]));
}
