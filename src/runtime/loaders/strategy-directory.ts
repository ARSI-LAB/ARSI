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

import {
  lstat,
  realpath,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
} from 'node:fs/promises';
import { basename, dirname, join, posix, resolve, sep } from 'node:path';
import type { JsonObject, JsonSchema } from '../../contracts/json.js';
import type { StrategyPermissionsDeclaration } from '../../contracts/recipe.js';
import { digest, object, string, freezeSnapshot } from '../../shared/json.js';
import { readPolicyDocument } from './document.js';
import { Policy } from '../policy/policy.js';
import type { Registry } from '../registry/index.js';
import {
  compareFilePaths,
  configPathFields,
  isResourceUrl,
} from '../../shared/paths.js';
import { readArtifactFiles } from '../storage/index.js';
import { pointerParent } from './config.js';
import { mergeDeclarations, type Binding } from './binding.js';
import {
  checkDependencyEdit,
  checkStrategyTypes,
  importStrategy,
  installStrategyPackages,
} from './strategy-modules.js';
import {
  directoryStrategyFormat,
  exists,
  materializeStrategy,
  readStrategyFiles,
  strategyLayout,
  strategyFile,
  privateFile,
} from './strategy-files.js';
import type { StrategySource } from './strategy.js';
export {
  directoryStrategyFormat,
  exportStrategyDirectory,
} from './strategy-files.js';

export { testStrategy } from './strategy-tests.js';

export interface StrategyDirectoryOptions {
  trust: 'strategy';
  runtimeDirectory?: string;
  include?: readonly string[];
  exclude?: readonly string[];
  permissions?: StrategyPermissionsDeclaration;
  locked?: StrategySource;
  /** Retry with a caller-supplied directory must identify the original selection. */
  verifySelection?: boolean;
  parent?: StrategySource;
  provided?: JsonObject;
  application?: JsonObject;
  check?: boolean;
  signal?: AbortSignal;
}
export interface LoadedStrategy {
  policy: Policy;
  registry: Registry;
  source: StrategySource;
  config: JsonObject;
}

function strategyRequest(
  directory: string,
  options: StrategyDirectoryOptions,
): string {
  return digest({
    path: directory,
    include: options.include ?? [],
    exclude: options.exclude ?? [],
    permission: options.permissions?.dependencies ?? 'locked',
  });
}

export function logicalPluginId(id: string): string {
  return id.replace(/^local\.(.+)\.[0-9a-f]{16}$/, '$1');
}

function fields(data: unknown, label: string): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error(label + ' must be an object');
  return Object.fromEntries(Object.entries(data));
}

async function defaultsFor(
  source: unknown,
  registry: Registry,
  revision: string,
  application: JsonObject,
): Promise<JsonObject> {
  const raw =
    typeof source === 'function'
      ? await source({ application: structuredClone(application) })
      : source;
  const result: JsonObject = {};
  const local = new Map<string, unknown>();
  for (const [name, value] of Object.entries(fields(raw ?? {}, 'bindings'))) {
    if (
      !/^[a-zA-Z][\w.-]*$/.test(name) ||
      [
        'memory',
        'reflection',
        'watchdog',
        'application',
        'acceptance',
        'constructor',
        'prototype',
      ].includes(name)
    )
      throw new Error('Invalid or reserved binding ' + name);
    const entry =
      typeof value === 'string'
        ? { plugin: value }
        : fields(value, 'Binding ' + name);
    const plugin =
      entry.plugin ?? (entry.create || entry.execute ? entry : undefined);
    const config = object(entry.config ?? {}, name + '.config');
    if (plugin === undefined || typeof plugin === 'string') {
      result[name] = object(
        typeof value === 'string' ? entry : value,
        'Binding ' + name,
      );
      continue;
    }
    const declaration = fields(plugin, 'Local plugin ' + name);
    const logical = string(declaration.id ?? name, 'Local plugin ID');
    if (!/^[a-zA-Z][\w.-]*$/.test(logical))
      throw new Error('Invalid local plugin ID ' + logical);
    const id = 'local.' + logical + '.' + revision.slice(0, 16);
    if (local.has(id) && local.get(id) !== plugin)
      throw new Error('Duplicate local plugin ID ' + logical);
    if (!local.has(id)) {
      const { registerStrategyPlugin } = await import(
        '../registry/strategy-plugin.js'
      );
      if (!registry.catalog().plugins.includes(id))
        registerStrategyPlugin(registry, id, plugin, revision);
      local.set(id, plugin);
    }
    result[name] = { plugin: id, config };
  }
  return result;
}

function mergeBindings(base: JsonObject, extra: JsonObject): JsonObject {
  const result = { ...base };
  for (const [name, value] of Object.entries(extra)) {
    const original = object(base[name] ?? {});
    const change = object(value);
    const switched =
      change.plugin !== undefined &&
      original.plugin !== undefined &&
      change.plugin !== original.plugin;
    result[name] = switched
      ? change
      : mergeDeclarations(original, change, '.', '.').value;
  }
  return result;
}

async function loadDefinition(
  root: string,
  entry: string,
  registry: Registry,
  content: string,
  options: StrategyDirectoryOptions,
): Promise<{ policy: Policy; config: JsonObject; declarationDigest: string }> {
  const path = join(root, entry);
  const directory = dirname(path);
  const configFile = join(directory, 'definition.yaml');
  const origins = new Map<string, string>();
  const metadata = (await exists(configFile))
    ? object(await readPolicyDocument(configFile, [], origins, root))
    : {};
  if (metadata.steps !== undefined || metadata.output !== undefined)
    throw new Error('definition.yaml may contain static metadata only');
  const module = await importStrategy(root, entry);
  const policy = fields(module.policy, 'policy.ts default export');
  const defaults = {
    ...object(metadata.defaults ?? {}),
    ...fields(policy.defaults ?? {}, 'Policy defaults'),
  };
  const embedded = policy.bindings ?? defaults.bindings;
  const application = options.application ?? {};
  const inline = await defaultsFor(embedded, registry, content, application);
  const bindings = await defaultsFor(
    module.bindings,
    registry,
    content,
    application,
  );
  const effectiveFile = join(directory, 'strategy.bindings.json');
  const saved = (await exists(effectiveFile))
    ? object(JSON.parse(await readFile(effectiveFile, 'utf8')))
    : {};
  // Explicit module and exported overrides originate at the entry, even when
  // a static default came from a nested schema document.
  const refreshOrigins = (value: JsonObject, path: string): void => {
    for (const [name, part] of Object.entries(value)) {
      const key = path + '/' + name.replaceAll('~', '~0').replaceAll('/', '~1');
      if (part && typeof part === 'object' && !Array.isArray(part))
        refreshOrigins(part, key);
      else
        for (const origin of origins.keys())
          if (origin === key || origin.startsWith(key + '/'))
            origins.delete(origin);
    }
  };
  if (
    policy.bindings !== undefined ||
    fields(policy.defaults ?? {}, 'Policy defaults').bindings !== undefined
  )
    refreshOrigins(inline, '/defaults/bindings');
  refreshOrigins(bindings, '/defaults/bindings');
  refreshOrigins(object(saved.bindings ?? {}), '/defaults/bindings');
  // A locked source may include additional Recipe overrides. Check the module's
  // evaluated declarations separately so they cannot drift on the next import.
  const evaluated = mergeBindings(inline, bindings);
  const {
    bindings: _inline,
    run: _run,
    migrateState: _migrate,
    ...values
  } = policy;
  const declarationDigest = digest(
    object({ ...values, defaults: { ...defaults, bindings: evaluated } }),
  );
  const selected = mergeBindings(evaluated, object(saved.bindings ?? {}));
  const required = object(policy.require ?? metadata.require ?? {});
  for (const [name, raw] of Object.entries(selected)) {
    const binding = object(raw);
    const plugin =
      object(options.provided?.[name] ?? {}).plugin ?? binding.plugin;
    if (!Object.hasOwn(required, name) && plugin !== undefined)
      required[name] = registry.get(string(plugin)).contract.id;
  }
  const { bindings: _bindings, ...definition } = policy;
  return {
    declarationDigest,
    policy: Policy.fromStrategy(
      {
        ...metadata,
        ...definition,
        require: required,
        defaults: { ...defaults, bindings: selected },
      },
      path,
      registry,
      origins,
    ),
    config: mergeDeclarations(
      object(policy.config ?? {}),
      object(saved.config ?? {}),
      directory,
      directory,
    ).value,
  };
}

/** Staging never mutates the live registry, the original checkout or the active graph. */
export async function loadStrategyDirectory(
  path: string,
  registry: Registry,
  options: StrategyDirectoryOptions,
): Promise<LoadedStrategy> {
  if (options.trust !== 'strategy')
    throw new Error(
      'Explicit policyExecution.trust: strategy is required before loading code',
    );
  const directory = resolve(
    basename(path) === 'policy.ts' ? dirname(path) : path,
  );
  const request = strategyRequest(directory, options);
  if (
    options.locked &&
    options.verifySelection &&
    options.locked.request !== request
  )
    throw new Error(
      'Retry cannot change the locked Strategy source, file selection or dependency permissions',
    );
  const layout = options.locked
    ? strategyLayout(options.locked)
    : await readStrategyFiles(directory, options.include, options.exclude);
  const { entry, tree } = layout;
  const permission = options.permissions?.dependencies ?? 'locked';
  if (options.locked && options.locked.manifest.permission !== permission)
    throw new Error(
      'Strategy dependency permission differs from the locked version',
    );
  const parent = options.parent ? strategyLayout(options.parent) : undefined;
  if (parent && parent.entry !== entry)
    throw new Error('Revision cannot change the Strategy source root');
  const dependencies = checkDependencyEdit(
    tree,
    entry,
    permission,
    parent?.tree,
  );
  const runtime = resolve(options.runtimeDirectory ?? '.rsi', 'strategies');
  const frozen = !!options.locked || dependencies.frozen;
  const identify = () => join(runtime, digest({ entry, tree, permission }));
  let root = identify();
  if (!frozen || !(await exists(root))) {
    await mkdir(runtime, { recursive: true });
    const staging = await mkdtemp(join(runtime, '.loading-'));
    try {
      await materializeStrategy(layout, staging);
      await installStrategyPackages(
        tree,
        entry,
        dirname(join(staging, entry)),
        permission,
        frozen,
        options.signal,
      );
      root = identify();
      try {
        await rename(staging, root);
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            (error.code === 'ENOTEMPTY' || error.code === 'EEXIST')
          )
        )
          throw error;
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  for (const file of tree.files) {
    if (
      (await readFile(join(root, file.path))).toString('base64') !== file.base64
    )
      throw new Error('Cached Strategy source changed: ' + file.path);
  }
  if (options.check) await checkStrategyTypes(root, tree);
  options.signal?.throwIfAborted();
  const view = registry.experimentView();
  try {
    const implementation = digest(
      tree.files.filter(
        (f) =>
          !f.path.endsWith('strategy.bindings.json') &&
          !f.path.split('/').includes('recipe-resources'),
      ),
    );
    const { policy, config, declarationDigest } = await loadDefinition(
      root,
      entry,
      view,
      implementation,
      options,
    );
    if (
      options.locked &&
      options.locked.manifest.declarationDigest !== declarationDigest
    )
      throw new Error(
        'Strategy declarations changed. A locked revision cannot change bindings or Policy metadata.',
      );
    const body = {
      declarationDigest,
      schemaVersion: directoryStrategyFormat,
      entry,
      tree,
      policyId: policy.id,
      permission,
    };
    const source = options.locked ?? {
      manifest: { ...body, revision: 'revision-' + digest(body) },
      request,
    };
    if (
      options.locked &&
      (source.manifest.permission !== permission ||
        source.manifest.policyId !== policy.id)
    )
      throw new Error(
        'Strategy identity or dependency permission differs from the locked version',
      );
    return { policy, registry: view, source: freezeSnapshot(source), config };
  } catch (error) {
    await view.dispose();
    throw error;
  }
}

export async function restoreStrategyDirectory(
  source: StrategySource,
  registry: Registry,
  runtimeDirectory: string,
): Promise<LoadedStrategy> {
  const permission = source.manifest.permission;
  if (
    permission !== 'locked' &&
    permission !== 'registry' &&
    permission !== 'unrestricted'
  )
    throw new Error('Invalid locked Strategy dependency permission');
  return loadStrategyDirectory('.', registry, {
    trust: 'strategy',
    runtimeDirectory,
    locked: source,
    permissions: { dependencies: permission },
  });
}

/** Keep Recipe overrides editable alongside the original default declarations.
 * Only schema-marked resources from business bindings and Policy are captured.
 */
export async function recordStrategyOverrides(
  source: StrategySource,
  directory: string,
  policy: Policy,
  configuration: JsonObject,
  bindings: Readonly<Record<string, Binding>>,
  overrides: JsonObject,
): Promise<StrategySource> {
  if (!Object.keys(configuration).length && !Object.keys(overrides).length)
    return source;
  const { entry, tree } = strategyLayout(source);
  const path = posix.join(posix.dirname(entry), 'strategy.bindings.json');
  const files = new Map(tree.files.map((file) => [file.path, file]));
  const prior = files.get(path);
  const previous = prior
    ? object(JSON.parse(Buffer.from(prior.base64, 'base64').toString('utf8')))
    : {};
  async function capture(
    name: string,
    config: JsonObject,
    schema: JsonSchema,
  ): Promise<void> {
    for (const field of configPathFields(schema, config)) {
      if (isResourceUrl(field.reference) || field.reference.includes('${'))
        continue;
      const original = resolve(directory, field.reference);
      // Missing paths are reported by definition locking, when resources are required.
      if (!(await exists(original))) continue;
      if (
        (await realpath(original)) !== original ||
        privateFile(basename(original)) ||
        original
          .split(sep)
          .some((name) =>
            ['.ssh', '.aws', '.kube', '.docker', '.gnupg'].includes(name),
          ) ||
        /(?:^|[\\/])\.rsi[\\/](?:experiments|workspaces|artifacts)(?:[\\/]|$)/.test(
          original,
        )
      )
        throw new Error('Invalid Strategy resource ' + name + field.pointer);
      const stat = await lstat(original);
      if (field.kind === 'file' ? !stat.isFile() : !stat.isDirectory())
        throw new Error('Invalid Strategy resource ' + name + field.pointer);
      const items = stat.isDirectory()
        ? await readArtifactFiles(original)
        : [
            {
              path: basename(original),
              mode: stat.mode & 0o777,
              base64: (await readFile(original)).toString('base64'),
            },
          ];
      const folder = posix.join(
        'recipe-resources',
        digest({ name, pointer: field.pointer }).slice(0, 24),
      );
      const prefix = posix.join(posix.dirname(entry), folder);
      for (const key of files.keys())
        if (key.startsWith(prefix + '/')) files.delete(key);
      for (const item of items) {
        if (item.path.split('/').some(privateFile)) continue;
        const target = posix.join(prefix, item.path);
        files.set(
          target,
          strategyFile(target, Buffer.from(item.base64, 'base64'), item.mode),
        );
      }
      const { parent, key } = pointerParent(config, field.pointer);
      const reference = stat.isDirectory()
        ? folder
        : posix.join(folder, basename(original));
      if (Array.isArray(parent)) parent[Number(key)] = reference;
      else parent[key] = reference;
    }
  }
  const config = structuredClone(configuration);
  await capture('policy', config, policy.configSchema);
  const supplied = structuredClone(overrides);
  for (const [name, entry] of Object.entries(supplied)) {
    await capture(
      name,
      object(object(entry).config ?? {}),
      bindings[name]!.definition.configSchema,
    );
  }
  const data = {
    config: mergeDeclarations(object(previous.config ?? {}), config, '.', '.')
      .value,
    bindings: mergeBindings(object(previous.bindings ?? {}), supplied),
  };
  files.set(
    path,
    strategyFile(path, Buffer.from(JSON.stringify(data, null, 2) + '\n')),
  );
  const { revision: _revision, ...body } = source.manifest;
  body.tree = {
    kind: 'file-tree',
    files: [...files.values()].sort(compareFilePaths),
  };
  return freezeSnapshot({
    request: source.request,
    manifest: { ...body, revision: 'revision-' + digest(body) },
  });
}
