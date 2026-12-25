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

import { validateFileTreePath } from '../../contracts/models/file-tree.js';
import { mkdir, lstat, readFile, mkdtemp, rename, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import {
  parseFileTree,
  type FileTreeArtifact,
  type JsonObject,
  type JsonValue,
} from '../../contracts/index.js';
import { runtimeEvolutionTriggerSchema } from '../../contracts/runtime-evolution.js';
import {
  canonical,
  digest,
  object,
  string,
  strings,
  unknownKeys,
} from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { configPathFields } from '../../shared/paths.js';
import { ExperimentStore } from '../storage/experiments.js';
import { FileArtifacts, inside, readArtifactFiles } from '../storage/index.js';
import {
  policyInterface,
  portableRevision,
  strategyFormat,
} from '../evolution/portable.js';
import { selectParameters } from '../evolution/parameters.js';
import { assignPointer } from '../evolution/resources.js';
import type { Registry } from '../registry/index.js';
import type { Policy } from '../policy/policy.js';
import type { Binding } from './binding.js';

import {
  readPluginPackage,
  strategyCodeFormat,
} from '../evolution/portable-plugin.js';
export interface StrategySource {
  manifest: JsonObject;
  request: string;
}

export async function loadStrategy(
  selection: JsonObject,
  directory: string,
  runtime: string,
  locked?: StrategySource,
): Promise<StrategySource | undefined> {
  const { revision, package: location, overrides } = selection;
  if (revision === undefined && location === undefined) {
    if (locked || overrides !== undefined)
      throw new Error('Expected a Policy revision or package');
    return;
  }
  if (revision !== undefined && location !== undefined)
    throw new Error('Only one Policy revision or package is allowed');
  const request = digest([
    selection.id ?? null,
    revision ?? null,
    location ?? null,
    overrides ?? null,
  ]);
  if (locked && request !== locked.request)
    throw new Error(
      'Retry cannot change the Policy strategy source or overrides',
    );
  let manifest: JsonObject;
  if (locked) manifest = locked.manifest;
  else if (revision !== undefined) {
    const store = new ExperimentStore(runtime);
    manifest = await portableRevision(
      store,
      (id) => store.forExperiment(id).artifacts,
      string(revision),
    );
  } else {
    const folder = resolve(directory, string(location)),
      file = join(folder, 'strategy.json');
    if (!(await lstat(folder)).isDirectory() || !(await lstat(file)).isFile())
      throw new Error('Expected a regular strategy package');
    const document = object(JSON.parse(await readFile(file, 'utf8')));
    manifest = object(document.manifest);
    if (document.digest !== digest(manifest))
      throw new Error('Strategy package digest mismatch');
    if (manifest.schemaVersion === strategyCodeFormat) {
      const packages: JsonObject = {};
      for (const entry of Object.values(object(manifest.plugins))) {
        const key = string(object(entry).package);
        if (!/^[a-f0-9]{64}$/.test(key))
          throw new Error('Invalid package path');
        packages[key] ??= await readPluginPackage(
          join(folder, 'plugins', key),
          key,
        );
      }
      manifest.packages = packages;
    }
  }
  if (
    (manifest.schemaVersion !== strategyFormat &&
      manifest.schemaVersion !== strategyCodeFormat) ||
    !/^revision-[a-f0-9]{64}$/.test(string(manifest.revision))
  )
    throw new Error('Invalid strategy package');
  unknownKeys(
    manifest,
    [
      'schemaVersion',
      'revision',
      'policyId',
      'interface',
      'body',
      'triggers',
      'bindings',
      'tree',
      ...(manifest.schemaVersion === strategyCodeFormat
        ? ['plugins', 'packages']
        : []),
    ],
    'strategy',
  );
  const triggers = object(manifest.triggers);
  unknownKeys(triggers, ['reflection', 'memory'], 'strategy.triggers');
  for (const trigger of Object.values(triggers))
    validate(runtimeEvolutionTriggerSchema, trigger, 'strategy.trigger');
  return { manifest, request };
}

async function installResources(
  tree: FileTreeArtifact,
  directories: Set<string>,
  base: string,
  target: string,
): Promise<void> {
  if (!tree.files.length && !directories.size) return;
  const artifacts = new FileArtifacts(join(base, 'artifacts'));
  const ref = await artifacts.putJson(tree);
  const staging = await mkdtemp(join(base, '.loading-'));
  try {
    await artifacts.materialize(ref, staging);
    for (const path of directories)
      await mkdir(inside(staging, path), { recursive: true });
    try {
      await rename(staging, target);
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          'code' in error &&
          ['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(String(error.code))
        )
      )
        throw error;
      if (
        !(await lstat(target)).isDirectory() ||
        canonical((await readArtifactFiles(target)).sort(byPath)) !==
          canonical(tree.files)
      )
        throw new Error('Cached strategy resources differ');
      for (const path of directories)
        if (!(await lstat(inside(target, path))).isDirectory())
          throw new Error('Invalid cached strategy directory');
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export type ImportedBinding = {
  values: JsonObject;
  paths: string[];
  resources: JsonObject;
  overrides: JsonObject;
};

function keys(pointer: string): string[] {
  if (!/^\/(?:[^~]|~[01])+$/.test(pointer))
    throw new Error('Invalid strategy configuration pointer');
  const parts = pointer
    .slice(1)
    .split('/')
    .map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~'));
  if (
    parts.some((key) => ['__proto__', 'prototype', 'constructor'].includes(key))
  )
    throw new Error('Unsafe strategy configuration pointer');
  return parts;
}

function pluck(value: JsonObject, pointer: string): JsonValue | undefined {
  let current: JsonValue = value;
  for (const key of keys(pointer)) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, key))
      return undefined;
    current = Array.isArray(current) ? current[Number(key)]! : current[key]!;
  }
  return current;
}

/** Install package values after inherited defaults, before the complete binding schema runs. */
export function applyStrategyFields(
  config: JsonObject,
  imported: ImportedBinding,
): void {
  const pointers = [...imported.paths, ...Object.keys(imported.resources)];
  // An imported list of Skills may have no corresponding default in the new Recipe.
  for (const pointer of pointers.sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true }),
  )) {
    const override = pluck(imported.overrides, pointer);
    const value = override === undefined ? imported.values[pointer] : override;
    const parts = keys(pointer);
    let current: JsonValue = config;
    for (const [index, key] of parts.entries()) {
      const next = parts[index + 1];
      if (Array.isArray(current)) {
        if (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) > current.length)
          throw new Error('Missing strategy array item at ' + pointer);
        if (Number(key) === current.length) current.push(null);
        if (next === undefined) break;
        current[Number(key)] ??= /^\d+$/.test(next) ? [] : {};
        current = current[Number(key)]!;
      } else {
        if (next === undefined) break;
        const container = object(current);
        if (!Object.hasOwn(container, key))
          container[key] = /^\d+$/.test(next) ? [] : {};
        current = container[key]!;
      }
    }
    assignPointer(config, pointer, value);
  }
}

export function validateStrategyFields(
  binding: Binding,
  imported: ImportedBinding,
): void {
  const schema = binding.definition.configSchema;
  selectParameters(schema, binding.config, {}, imported.paths);
  const fields = configPathFields(schema, binding.config);
  for (const [pointer, resource] of Object.entries(imported.resources)) {
    if (
      !fields.some(
        (f) => f.pointer === pointer && f.kind === object(resource).kind,
      )
    )
      throw new Error(
        'Incompatible strategy resource ' + binding.name + pointer,
      );
  }
}

export async function strategyBindings(
  manifest: JsonObject,
  selection: JsonObject,
  policy: Policy,
  registry: Registry,
  provided: JsonObject,
  runtime: string,
): Promise<Map<string, ImportedBinding>> {
  if (
    policy.id !== manifest.policyId ||
    policyInterface(policy.toJSON()) !== manifest.interface
  )
    throw new Error('Incompatible strategy Policy interface');
  const declarations = object(manifest.bindings);
  const overrides = object(object(selection.overrides ?? {}).bindings ?? {});
  unknownKeys(
    declarations,
    Object.keys(policy.requirements),
    'strategy.bindings',
  );
  unknownKeys(
    overrides,
    Object.keys(declarations),
    'policy.overrides.bindings',
  );
  const result = new Map<string, ImportedBinding>();
  const tree = parseFileTree(manifest.tree);
  tree.files.sort(byPath);
  const directories = new Set<string>();
  const base = join(runtime, 'strategies');
  const folder = join(
    base,
    digest({
      tree,
      roots: Object.fromEntries(
        Object.entries(declarations).map(([name, entry]) => [
          name,
          object(entry).resources,
        ]),
      ),
    }),
  );
  const used = new Set<string>();
  for (const name of Object.keys(policy.requirements)) {
    const original = object(provided[name] ?? {}),
      entry = object(declarations[name]);
    const plugin = string(entry.plugin);
    if (
      registry.identity(plugin) !== entry.identity ||
      (original.plugin !== undefined && original.plugin !== plugin)
    )
      throw new Error('Incompatible strategy plugin for ' + name);
    const paths = strings(entry.paths),
      values = structuredClone(object(entry.values));
    unknownKeys(values, paths, 'strategy configuration');
    const roots = object(entry.resources);
    for (const [pointer, raw] of Object.entries(roots)) {
      const resource = object(raw),
        path = string(resource.path);
      validateFileTreePath(path, new Set());
      if (resource.kind === 'directory') directories.add(path);
      const files = tree.files.filter((f) =>
        resource.kind === 'file'
          ? f.path === path
          : resource.kind === 'directory' && f.path.startsWith(path + '/'),
      );
      if (resource.kind !== 'directory' && !files.length)
        throw new Error('Missing strategy resource ' + name + pointer);
      files.forEach((f) => used.add(f.path));
      values[pointer] = inside(folder, path);
    }
    const config = object(original.config ?? {});
    const replacement = object(object(overrides[name] ?? {}).config ?? {});
    const owned = [...paths, ...Object.keys(roots)];
    for (const pointer of owned) {
      const explicit = pluck(config, pointer);
      if (
        explicit !== undefined &&
        pluck(replacement, pointer) === undefined &&
        (values[pointer] === undefined ||
          canonical(explicit) !== canonical(values[pointer]))
      )
        throw new Error(
          'Conflicting binding ' +
            name +
            pointer +
            '. Use policy.overrides.bindings',
        );
    }
    const checkOverrides = (value: JsonValue, path: string): void => {
      for (const [key, child] of Object.entries(
        Array.isArray(value) ? value : object(value),
      )) {
        const pointer =
          path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
        if (owned.includes(pointer)) continue;
        if (!owned.some((p) => p.startsWith(pointer + '/')))
          throw new Error('Unknown strategy override ' + name + pointer);
        checkOverrides(child, pointer);
      }
    };
    checkOverrides(replacement, '');
    provided[name] = { ...original, plugin };
    result.set(name, {
      values,
      paths,
      resources: roots,
      overrides: replacement,
    });
  }
  if (used.size !== tree.files.length)
    throw new Error('Unused strategy resource');
  await installResources(tree, directories, base, folder);
  return result;
}
