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
  mkdir,
  lstat,
  readFile,
  writeFile,
  rm,
  realpath,
  readdir,
} from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import type {
  JsonObject,
  PluginRuntime,
  PluginGrant,
} from '../../contracts/index.js';
import {
  digest,
  object,
  string,
  strings,
  unknownKeys,
} from '../../shared/json.js';
import {
  metadata,
  verifyPluginArtifact,
  type PluginArtifact,
} from '../services/plugin-execution/artifact.js';
import {
  requireIsolation,
  processIsolation,
} from '../services/plugin-execution/isolation.js';
import { portableText, portableValue } from './portable.js';

export type PackageGrants = {
  runtime: PluginRuntime;
  grant: PluginGrant;
  config?: JsonObject;
};
export const strategyCodeFormat = 'rsi.strategy/v2';
export function portablePlugin(
  artifact: PluginArtifact,
  secrets: string[] = [],
): JsonObject {
  verifyPluginArtifact(artifact);
  const { metadata, files, sourceDigest, lock } = artifact;
  for (const text of Object.values(files)) portableText(text, secrets);
  portableValue(object(metadata), secrets);
  return {
    schemaVersion: 'rsi.plugin/v1',
    entry: string(lock.entry),
    dependencies: object(lock.dependencies),
    files,
    sourceDigest,
    metadata: object(metadata),
  };
}
function safe(path: string): void {
  if (
    path
      .split('/')
      .some(
        (part) =>
          !/^[-.\w]+$/.test(part) ||
          ['.', '..', 'node_modules', '__proto__'].includes(part),
      )
  )
    throw new Error('Invalid plugin package path');
}
function content(data: JsonObject): Record<string, string> {
  unknownKeys(
    data,
    [
      'schemaVersion',
      'entry',
      'dependencies',
      'files',
      'sourceDigest',
      'metadata',
    ],
    'plugin',
  );
  const files: Record<string, string> = {};
  for (const [path, body] of Object.entries(object(data.files))) {
    safe(path);
    if (typeof body !== 'string') throw new Error('Invalid source text');
    files[path] = body;
  }
  if (
    data.schemaVersion !== 'rsi.plugin/v1' ||
    !Object.hasOwn(files, string(data.entry)) ||
    digest(files) !== data.sourceDigest
  )
    throw new Error('Plugin package digest mismatch');
  return files;
}
export async function writePluginPackage(
  directory: string,
  data: JsonObject,
): Promise<void> {
  const files = content(data);
  const { files: _, ...manifest } = data;
  await mkdir(dirname(directory), { recursive: true });
  await mkdir(directory);
  try {
    for (const [path, body] of Object.entries(files)) {
      const file = join(directory, 'source', path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, body, { flag: 'wx' });
    }
    await writeFile(
      join(directory, 'plugin.json'),
      JSON.stringify({ manifest, digest: digest(data) }, null, 2) + '\n',
      { flag: 'wx' },
    );
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
export async function readPluginPackage(
  directory: string,
  expected?: string,
): Promise<JsonObject> {
  if (
    (await realpath(directory)) !== resolve(directory) ||
    (await lstat(join(directory, 'plugin.json'))).isSymbolicLink()
  )
    throw new Error('Linked plugin package');
  const doc = object(
    JSON.parse(await readFile(join(directory, 'plugin.json'), 'utf8')),
  );
  const manifest = object(doc.manifest);
  const files: Record<string, string> = {};
  async function read(path: string): Promise<void> {
    const folder = join(directory, 'source', path);
    if (!(await lstat(folder)).isDirectory())
      throw new Error('Linked plugin source');
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const key = path ? path + '/' + entry.name : entry.name;
      safe(key);
      if (entry.isDirectory()) await read(key);
      else if (entry.isFile())
        files[key] = new TextDecoder('utf-8', { fatal: true }).decode(
          await readFile(join(folder, entry.name)),
        );
      else throw new Error('Linked plugin source');
    }
  }
  await read('');
  const data = { ...manifest, files };
  if (doc.digest !== digest(data) || (expected && expected !== doc.digest))
    throw new Error('Plugin package digest mismatch');
  content(data);
  return data;
}
export function authorizePackage(
  data: JsonObject,
  { runtime, grant }: PackageGrants,
): ReturnType<typeof metadata> {
  requireIsolation(runtime.execution, processIsolation());
  content(data);
  const definition = metadata(data.metadata);
  for (const service of definition.capabilities!.services)
    if (!grant.services.includes(service))
      throw new Error('Denied package capability ' + service);
  for (const [name, version] of Object.entries(
    object(object(data.dependencies).npm),
  ))
    if (runtime.npm?.[name] !== version)
      throw new Error('Denied package dependency ' + name);
  return definition;
}
export async function rebuildPlugin(
  data: JsonObject,
  grants: PackageGrants,
): Promise<PluginArtifact> {
  const expected = authorizePackage(data, grants);
  const { runtime, config } = grants;
  const { buildPlugin } = await import('../services/plugin-execution/build.js');
  const artifact = await buildPlugin(
    {
      files: content(data),
      entry: string(data.entry),
      resources: strings(object(data.dependencies).resources),
      npm: runtime.npm,
      execution: runtime.execution,
      config,
      timeoutMs: runtime.workerTimeoutSeconds * 1000,
    },
    AbortSignal.timeout(runtime.workerTimeoutSeconds * 1000),
  );
  if (
    digest(expected) !== digest(artifact.metadata) ||
    digest(artifact.lock.dependencies) !== digest(data.dependencies)
  )
    throw new Error('Rebuilt plugin metadata or dependency lock differs');
  return artifact;
}
export async function loadPluginPackage(
  directory: string,
  grants: PackageGrants,
): Promise<PluginArtifact> {
  return rebuildPlugin(await readPluginPackage(directory), grants);
}
