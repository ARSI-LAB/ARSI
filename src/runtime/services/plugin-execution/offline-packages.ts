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

import { createRequire } from 'node:module';
import { existsSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { mkdir, writeFile, symlink } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { digest, object, string } from '../../../shared/json.js';

type PackageCopy = {
  name: string;
  version: string;
  files: Map<string, Buffer>;
  dependencies: Map<string, PackageCopy>;
};

function moduleName(name: string): void {
  if (!/^(@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(name))
    throw new Error('Invalid dependency ' + name);
}

function capture(
  directory: string,
  files: Map<string, Buffer>,
  prefix = '',
): void {
  for (const entry of readdirSync(join(directory, prefix), {
    withFileTypes: true,
  })) {
    if (entry.name === 'node_modules') continue;
    const path = prefix + entry.name;
    if (entry.isDirectory()) capture(directory, files, path + '/');
    else if (entry.isFile())
      files.set(path, readFileSync(join(directory, path)));
    else throw new Error('Unsupported linked dependency member ' + path);
  }
}

/** Resolve the locally installed closure without loading any of its JavaScript. */
export function offlinePackages(
  root: string,
  lockPath: string,
  npm: Record<string, unknown>,
) {
  const packages = new Map<string, PackageCopy>();
  const direct = new Map<string, PackageCopy>();
  function read(
    name: string,
    path: string,
    requiredVersion?: string,
  ): PackageCopy {
    const parent = realpathSync(path);
    const manifest = join(parent, 'package.json');
    const files = new Map<string, Buffer>();
    capture(parent, files);
    const data = object(
      JSON.parse(files.get('package.json')!.toString('utf8')),
    );
    const version = string(data.version);
    if (
      data.name !== name ||
      (requiredVersion !== undefined && version !== requiredVersion)
    )
      throw new Error(
        'Unavailable offline dependency ' + name + '@' + requiredVersion,
      );
    const node: PackageCopy = { name, version, files, dependencies: new Map() };
    packages.set(parent, node);
    const regular = object(data.dependencies ?? {});
    const optional = object(data.optionalDependencies ?? {});
    const peers = object(data.peerDependencies ?? {});
    const meta = object(data.peerDependenciesMeta ?? {});
    const resolver = createRequire(manifest);
    for (const alias of Object.keys({
      ...regular,
      ...optional,
      ...peers,
    }).sort()) {
      moduleName(alias);
      const folder = resolver.resolve
        .paths(alias)
        ?.map((dir) => join(dir, alias))
        .find((dir) => existsSync(join(dir, 'package.json')));
      if (!folder) {
        if (
          Object.hasOwn(optional, alias) ||
          object(meta[alias] ?? {}).optional === true
        )
          continue;
        throw new Error(
          'Unavailable offline dependency ' + alias + ' of ' + name,
        );
      }
      const existing = packages.get(realpathSync(folder));
      node.dependencies.set(alias, existing ?? read(alias, folder));
    }
    return node;
  }
  for (const name of Object.keys(npm).sort()) {
    moduleName(name);
    const version = string(npm[name]);
    const folder = join(root, 'node_modules', name);
    if (
      !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version) ||
      !existsSync(join(folder, 'package.json'))
    )
      throw new Error('Unavailable offline dependency ' + name + '@' + version);
    const node =
      packages.get(realpathSync(folder)) ?? read(name, folder, version);
    if (node.name !== name || node.version !== version)
      throw new Error('Offline dependency version mismatch ' + name);
    direct.set(name, node);
  }
  const nodes = [...packages.values()];
  const links = (deps: Map<string, PackageCopy>) =>
    Object.fromEntries([...deps].map(([k, v]) => [k, nodes.indexOf(v)]));
  const integrity = digest({
    lock: digest(readFileSync(lockPath, 'utf8')),
    direct: links(direct),
    closure: nodes.map((node) => ({
      name: node.name,
      version: node.version,
      dependencies: links(node.dependencies),
      files: Object.fromEntries(
        [...node.files].map(([path, body]) => [
          path,
          digest(body.toString('base64')),
        ]),
      ),
    })),
  });
  async function materialize(directory: string): Promise<void> {
    const store = resolve(
      directory,
      '.pnpm',
      digest({ platform: process.platform, arch: process.arch, integrity }),
    );
    const modules = (n: PackageCopy) =>
      join(store, String(nodes.indexOf(n)), 'node_modules');
    const target = (n: PackageCopy) => join(modules(n), n.name);
    // Write the bytes that were checked. Every junction stays in this private store.
    for (const node of nodes) {
      const directories = new Set<string>();
      for (const [path, body] of node.files) {
        const file = join(target(node), path);
        const folder = dirname(file);
        if (!directories.has(folder)) {
          await mkdir(folder, { recursive: true });
          directories.add(folder);
        }
        await writeFile(file, body, { flag: 'wx' });
      }
    }
    async function link(dir: string, dependencies: Map<string, PackageCopy>) {
      for (const [name, node] of dependencies) {
        const path = join(dir, name);
        if (path === target(node)) continue;
        await mkdir(dirname(path), { recursive: true });
        await symlink(target(node), path, 'junction');
      }
    }
    for (const node of nodes) await link(modules(node), node.dependencies);
    await link(join(directory, 'node_modules'), direct);
  }
  return { integrity, materialize };
}
