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

import { lstat, readFile } from 'node:fs/promises';
import { basename, isAbsolute, posix, relative, resolve, sep } from 'node:path';
import type { JsonObject, JsonSchema } from '../../contracts/json.js';
import {
  digest,
  freezeSnapshot,
  object,
  string,
  unknownKeys,
} from '../../shared/json.js';
import {
  compareFilePaths,
  configPathFields,
  isResourceUrl,
} from '../../shared/paths.js';
import { validate, validateResolved } from '../../shared/schema.js';
import type { Policy } from '../policy/policy.js';
import type { Registry } from '../registry/index.js';
import { readArtifactFiles } from '../storage/index.js';
import { Binding, mergeDeclarations } from './binding.js';
import { pointerParent, resolvePaths } from './config.js';
import {
  exists,
  directSourcePath,
  privateFile,
  strategyFile,
  strategyLayout,
} from './strategy-files.js';
import type { StrategySource } from './strategy.js';

export function pluginSelector(id: string): string {
  return id.replace(/^(local\..+)\.[0-9a-f]{16}$/, '$1');
}

/** A revision fixes the entire configuration. Modules only supply implementations. */
export async function readStrategyConfig(
  directory: string,
  local: ReadonlyMap<string, string>,
) {
  const file = resolve(directory, 'config.json');
  if (!(await exists(file))) return;
  const data = object(JSON.parse(await readFile(file, 'utf8')), 'config.json');
  unknownKeys(data, ['policy', 'bindings'], 'config.json');
  const policy = object(data.policy, 'config.json.policy');
  const bindings = object(data.bindings, 'config.json.bindings');
  for (const [name, value] of Object.entries(bindings)) {
    const label = 'config.json.bindings.' + name;
    const binding = object(value, label);
    unknownKeys(binding, ['plugin', 'config'], label);
    const plugin = string(binding.plugin, label + '.plugin');
    object(binding.config, label + '.config');
    if (plugin.startsWith('local.')) {
      const implementation = local.get(plugin);
      if (!implementation)
        throw new Error(label + ': missing local implementation ' + plugin);
      binding.plugin = implementation;
    }
  }
  return { policy, bindings };
}

export function resolveStrategyConfig(
  policy: Policy,
  registry: Registry,
  config: JsonObject,
  resolved: boolean,
  overrides?: {
    config: JsonObject;
    bindings: JsonObject;
    directory: string;
    complete?: boolean;
  },
) {
  const directory = overrides?.directory ?? policy.directory;
  const settings = mergeDeclarations(
    config,
    overrides?.config ?? {},
    policy.directory,
    directory,
  );
  (resolved ? validateResolved : validate)(
    policy.configSchema,
    settings.value,
    'recipe.policy.config',
  );
  const policyConfig = resolvePaths(
    settings.value,
    policy.configSchema,
    settings.directory,
  );
  const provided = overrides?.bindings ?? {};
  const bindings: Record<string, Binding> = {};
  for (const name of Object.keys(provided)) {
    if (!Object.hasOwn(policy.requirements, name))
      throw new Error(
        'Binding ' +
          name +
          ' is not declared in Policy ' +
          policy.id +
          ' require',
      );
  }
  for (const name of Object.keys(policy.requirements)) {
    bindings[name] = Binding.fromPolicy(
      name,
      policy,
      registry,
      provided,
      directory,
      resolved,
      overrides?.complete,
    );
  }
  return { policyConfig, bindings };
}

function pluginIdentities(
  bindings: Readonly<Record<string, Binding>>,
  registry: Registry,
) {
  return Object.fromEntries(
    Object.entries(bindings)
      .filter(([name]) => !name.startsWith('_'))
      .map(([name, binding]) => [
        name,
        {
          plugin: pluginSelector(binding.pluginId),
          contract: binding.definition.contract.id,
          implementation: registry.identity(binding.pluginId),
        },
      ]),
  );
}

/** Embed external Recipe resources only at creation. Edits must reference files in the draft. */
export async function sealStrategy(
  source: StrategySource,
  policy: Policy,
  registry: Registry,
  configuration: JsonObject,
  bindings: Readonly<Record<string, Binding>>,
  initializing: boolean,
): Promise<StrategySource> {
  const { entry, tree } = strategyLayout(source);
  const directory = posix.dirname(entry);
  const root = resolve(policy.directory, posix.relative(directory, '.'));
  const files = new Map(tree.files.map((f) => [f.path, f]));
  const configPath = posix.join(directory, 'config.json');
  async function capture(
    name: string,
    params: JsonObject,
    schema: JsonSchema,
  ): Promise<JsonObject> {
    const config = structuredClone(params);
    for (const field of configPathFields(schema, config)) {
      if (isResourceUrl(field.reference) || field.reference.includes('${'))
        continue;
      const original = resolve(policy.directory, field.reference);
      const local = relative(root, original).split(sep).join('/');
      const internal =
        !isAbsolute(local) && local !== '..' && !local.startsWith('../');
      const label = 'Invalid Strategy resource ' + name + field.pointer;
      if (internal) {
        const found =
          field.kind === 'file'
            ? files.has(local)
            : [...files.keys()].some((key) =>
                key.startsWith(local ? local + '/' : ''),
              );
        if (!found && !initializing)
          throw new Error(label + ': missing ' + field.kind + ' ' + local);
        const { parent, key } = pointerParent(config, field.pointer);
        const reference = posix.relative(directory, local) || '.';
        if (Array.isArray(parent)) parent[Number(key)] = reference;
        else parent[key] = reference;
        continue;
      }
      if (!initializing)
        throw new Error(label + ': outside the Strategy directory');
      // Missing paths are reported by definition locking, when resources are required.
      if (!(await exists(original))) continue;
      if (
        !(await directSourcePath(original)) ||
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
    return config;
  }

  const effective: JsonObject = {};
  for (const [name, binding] of Object.entries(bindings)) {
    if (name.startsWith('_')) continue;
    effective[name] = {
      plugin: pluginSelector(binding.pluginId),
      config: await capture(
        name,
        binding.config,
        binding.definition.configSchema,
      ),
    };
  }
  const data = {
    policy: await capture('policy', configuration, policy.configSchema),
    bindings: effective,
  };
  const plugins = pluginIdentities(bindings, registry);
  if (!initializing && source.manifest.plugins) {
    if (
      digest(plugins) !== digest(source.manifest.plugins) ||
      digest(data) !== source.manifest.configDigest
    )
      throw new Error(
        'The locked Strategy implementation or configuration changed',
      );
    return source;
  }
  if (initializing)
    files.set(
      configPath,
      strategyFile(
        configPath,
        Buffer.from(JSON.stringify(data, null, 2) + '\n'),
      ),
    );
  const {
    revision: _revision,
    declarationDigest: _declaration,
    ...body
  } = source.manifest;
  const { defaults: _defaults, ...declaration } = policy.toJSON();
  body.declaration = declaration;
  body.plugins = plugins;
  body.configDigest = digest(data);
  body.tree = {
    kind: 'file-tree',
    files: [...files.values()].sort(compareFilePaths),
  };
  return freezeSnapshot({
    request: source.request,
    manifest: { ...body, revision: 'revision-' + digest(body) },
  });
}
