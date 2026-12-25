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
  readFile,
  readdir,
  realpath,
  mkdir,
  writeFile,
} from 'node:fs/promises';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, object, string, strings } from '../../shared/json.js';
import { Registry } from '../registry/index.js';
import {
  imports,
  localTarget,
} from '../services/plugin-execution/dependencies.js';

export type PluginSourceSnapshot = {
  pluginId: string;
  implementationDigest: string;
  entry: string;
  files: Record<string, string>;
  resources: string[];
  readonly: string[];
  sourceDigest: string;
};
function rewrite(
  path: string,
  body: string,
  resolve: (s: string) => string,
): string {
  for (const { name, start, end } of imports(path, body).reverse()) {
    const replacement = resolve(name);
    if (replacement !== name)
      body =
        body.slice(0, start) + JSON.stringify(replacement) + body.slice(end);
  }
  return body;
}
export function privateSource(
  snapshot: PluginSourceSnapshot,
  helpers: string[],
): PluginSourceSnapshot {
  const selected = new Set(helpers);
  for (const name of selected)
    if (
      !snapshot.readonly.includes(name) ||
      !/^src\/(plugins\/)?shared\/.+\.ts$/.test(name)
    )
      throw new Error('Invalid shared helper ' + name);
  const target = (p: string) => (selected.has(p) ? 'internal/' + p : p);
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(snapshot.files)) {
    const name = target(path);
    if (Object.hasOwn(files, name)) throw new Error('Duplicate private source');
    files[name] =
      !path.endsWith('.ts') ||
      (!selected.has(path) && snapshot.readonly.includes(path))
        ? text
        : rewrite(path, text, (specifier) => {
            if (!specifier.startsWith('.')) return specifier;
            const destination = target(localTarget(path, specifier));
            const relative = posix
              .relative(posix.dirname(name), destination)
              .replace(/\.ts$/, '.js');
            return relative.startsWith('.') ? relative : './' + relative;
          });
    if (selected.has(path)) files[path] = text;
  }
  return { ...snapshot, files, sourceDigest: digest(files) };
}
async function builtins(
  root: string,
  only?: string,
): Promise<PluginSourceSnapshot[]> {
  const { builtinSourceDefinitions } = await import('../builtins.js');
  const snapshots: PluginSourceSnapshot[] = [];
  const registry = new Registry();
  try {
    for (const [directory, definition] of builtinSourceDefinitions()) {
      if (only && definition.id !== only) continue;
      registry.registerOperation(definition);
      const base = 'src/plugins/' + directory + '/';
      const entry = base + 'index.ts';
      const files: Record<string, string> = {};
      const resources: string[] = [];
      const queue = new Set([entry]);
      for (const path of queue) {
        if (!/^src\/(shared|contracts|plugins)\//.test(path))
          throw new Error('Forbidden source ' + path);
        const body = await readFile(join(root, path), 'utf8');
        files[path] = rewrite(path, body, (name) => {
          if (!name.startsWith('.')) return name;
          const dep = localTarget(path, name);
          if (
            [
              'src/contracts/index.ts',
              'src/contracts/plugin-types/index.ts',
            ].includes(dep)
          )
            return 'arsi/contracts';
          queue.add(dep);
          return name;
        });
      }
      for (const name of await readdir(join(root, base), { recursive: true })) {
        const path = base + name.replaceAll('\\', '/');
        if (!/\.(md|json|ya?ml|txt|py)$/.test(path)) continue;
        resources.push(path);
        files[path] = await readFile(join(root, path), 'utf8');
      }
      files['index.ts'] =
        "import * as mod from './" +
        entry.replace(/\.ts$/, '.js') +
        "';\nconst implementation = Object.values(mod).find(value=>value && typeof value==='object' && 'create' in value);\nexport default {...implementation,capabilities:{services:[],bindings:{}}};\n";
      snapshots.push({
        pluginId: definition.id,
        implementationDigest: registry.identity(definition.id),
        entry: 'index.ts',
        files,
        resources: resources.sort(),
        readonly: Object.keys(files)
          .filter((p) => p.startsWith('src/') && !p.startsWith(base))
          .sort(),
        sourceDigest: digest(files),
      });
    }
    return snapshots;
  } finally {
    await registry.dispose();
  }
}
const packaged = fileURLToPath(
  new URL('../../../plugin-sources/', import.meta.url),
);
export async function packageSources(root: string): Promise<void> {
  await mkdir(packaged, { recursive: true });
  for (const snapshot of await builtins(root))
    await writeFile(
      join(packaged, snapshot.pluginId + '.json'),
      JSON.stringify(snapshot),
    );
}
async function readSnapshot(path: string): Promise<PluginSourceSnapshot> {
  if ((await lstat(path)).isSymbolicLink())
    throw new Error('Source link denied');
  const raw = object(JSON.parse(await readFile(path, 'utf8')));
  const files: Record<string, string> = {};
  for (const [name, content] of Object.entries(object(raw.files))) {
    if (
      name
        .split('/')
        .some(
          (p) =>
            !/^[-.\w]+$/.test(p) ||
            ['.', '..', 'node_modules', '__proto__'].includes(p),
        ) ||
      typeof content !== 'string'
    )
      throw new Error('Invalid source path ' + name);
    files[name] = content;
  }
  const entry = string(raw.entry);
  const sourceDigest = string(raw.sourceDigest);
  const resources = strings(raw.resources);
  if (
    !Object.hasOwn(files, entry) ||
    resources.some((p) => !Object.hasOwn(files, p)) ||
    digest(files) !== sourceDigest
  )
    throw new Error('Invalid source identity');
  return {
    files,
    entry,
    resources,
    sourceDigest,
    pluginId: string(raw.pluginId),
    implementationDigest: string(raw.implementationDigest),
    readonly: strings(raw.readonly),
  };
}
export async function resolvePluginSource(
  id: string,
  implementationDigest: string,
  directories: string[] = [],
): Promise<PluginSourceSnapshot> {
  if (!/^[\w][\w.-]*$/.test(id)) throw new Error('Invalid source identity');
  const dev = import.meta.url.endsWith('.ts');
  const candidates = dev
    ? await builtins(fileURLToPath(new URL('../../../', import.meta.url)), id)
    : [];
  for (const directory of [...(dev ? [] : [packaged]), ...directories]) {
    if ((await realpath(directory)) !== resolve(directory))
      throw new Error('Source directory link denied');
    if ((await readdir(directory)).includes(id + '.json'))
      candidates.push(await readSnapshot(join(directory, id + '.json')));
  }
  const matches = candidates.filter(
    (c) => c.pluginId === id && c.implementationDigest === implementationDigest,
  );
  if (matches.length !== 1)
    throw new Error('Expected one matching source identity for ' + id);
  return matches[0]!;
}
