import { lstat, readFile, mkdtemp, rename, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import {
  parseFileTree,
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
import { FileArtifacts, inside } from '../storage/index.js';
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
  }
  if (
    manifest.schemaVersion !== strategyFormat ||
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
    ],
    'strategy',
  );
  const triggers = object(manifest.triggers);
  unknownKeys(triggers, ['reflection', 'memory'], 'strategy.triggers');
  for (const trigger of Object.values(triggers))
    validate(runtimeEvolutionTriggerSchema, trigger, 'strategy.trigger');
  return { manifest, request };
}

async function resources(
  manifest: JsonObject,
  runtime: string,
): Promise<string> {
  const tree = parseFileTree(manifest.tree);
  tree.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const base = join(runtime, 'strategies');
  const target = join(base, digest(tree));
  if (!tree.files.length) return target;
  const artifacts = new FileArtifacts(join(base, 'artifacts'));
  const ref = await artifacts.putJson(tree);
  const staging = await mkdtemp(join(base, '.loading-'));
  try {
    await artifacts.materialize(ref, staging);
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
        (await artifacts.capture(target)) !== ref
      )
        throw new Error('Cached strategy resources differ');
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return target;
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
  for (const pointer of [
    ...imported.paths,
    ...Object.keys(imported.resources),
  ]) {
    const override = pluck(imported.overrides, pointer);
    const value = override === undefined ? imported.values[pointer] : override;
    let current: JsonValue = config;
    for (const key of keys(pointer).slice(0, -1)) {
      if (Array.isArray(current)) current = current[Number(key)]!;
      else {
        const container = object(current);
        if (!Object.hasOwn(container, key)) container[key] = {};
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
  const folder = await resources(manifest, runtime);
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
      if (
        !path ||
        path.includes('\\') ||
        path.split('/').some((k) => !k || k === '..' || k === '.') ||
        /^[a-z]:/i.test(path)
      )
        throw new Error('Invalid strategy resource path');
      const files = tree.files.filter((f) =>
        resource.kind === 'file'
          ? f.path === path
          : resource.kind === 'directory' && f.path.startsWith(path + '/'),
      );
      if (!files.length)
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
    const checkOverrides = (value: JsonObject, path: string): void => {
      for (const [key, child] of Object.entries(value)) {
        const pointer =
          path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
        if (owned.includes(pointer)) continue;
        if (!owned.some((p) => p.startsWith(pointer + '/')))
          throw new Error('Unknown strategy override ' + name + pointer);
        checkOverrides(object(child), pointer);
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
  return result;
}
