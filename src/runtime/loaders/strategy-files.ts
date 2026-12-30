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
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import {
  dirname,
  join,
  relative,
  resolve,
  sep,
  isAbsolute,
  matchesGlob,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseFileTree,
  validateFileTreePath,
  type FileTreeArtifact,
  type FileTreeFile,
} from '../../contracts/models/file-tree.js';
import { digest, object, string } from '../../shared/json.js';
import { secretValues } from '../../shared/secrets.js';
import { canonicalDestinationPath } from '../evolution/resources.js';
import type { StrategySource } from './strategy.js';

export const directoryStrategyFormat = 'rsi.strategy-directory/v1';
export const layoutFile = 'strategy.layout.json';

interface SourceLayout {
  entry: string;
  tree: FileTreeArtifact;
}

const builtins = fileURLToPath(new URL('../../policies/', import.meta.url));
const excluded = new Set([
  '.git',
  '.rsi',
  '.scratch',
  '.cache',
  'coverage',
  '__pycache__',
  'node_modules',
  'dist',
  '.npmrc',
  '.git-credentials',
  '.pypirc',
  '.envrc',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  '.kube',
  '.docker',
  '.netrc',
  '.pnpmfile.cjs',
  '.ssh',
  '.aws',
  '.gnupg',
  '.yarnrc.yml',
]);
export function privateFile(name: string): boolean {
  return (
    excluded.has(name) ||
    /^\.env(?:\.|$)|^(?:credentials|secrets?)(?:\.|$)|\.(?:key|pem|p12|pfx)$/i.test(
      name,
    )
  );
}

export async function directSourcePath(
  path: string,
): Promise<string | undefined> {
  const canonical = await realpath(path);
  if (canonical === path) return canonical;
  if (process.platform !== 'win32') return;
  // Windows expands short names such as RUNNER~1 even without a link.
  // Reject aliases of private files and check each ancestor for junctions.
  const parts = path.split(sep);
  if (
    canonical
      .split(sep)
      .some((part, i) => part !== parts[i] && privateFile(part))
  )
    return;
  for (
    let current = path;
    current !== dirname(current);
    current = dirname(current)
  )
    if ((await lstat(current)).isSymbolicLink()) return;
  return canonical;
}

export function containsPath(base: string, file: string): boolean {
  const path = relative(base, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}
function local(base: string, path: string): string {
  return relative(base, path).split(sep).join('/');
}

export async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return false;
    throw error;
  }
}

function checkOverrides(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (
      /^(?:api[-_]?key|(?:access|auth)[-_]?token|password|client[-_]?secret|authorization)$/i.test(
        key,
      ) &&
      typeof child === 'string' &&
      child &&
      !/\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(child)
    )
      throw new Error(
        'Strategy credential must be an environment reference: ' + key,
      );
    checkOverrides(child);
  }
}

function checkContent(
  name: string,
  bytes: Buffer,
  secrets: readonly string[],
): void {
  if (/(?:^|\/)config\.json$/.test(name))
    checkOverrides(JSON.parse(bytes.toString('utf8')));
  if (
    secrets.some((s) => bytes.includes(s)) ||
    /https?:\/\/[^\s/:@]+:[^\s/@]+@/.test(bytes.toString('utf8')) ||
    /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|(?:api[-_]?key|(?:access|auth)[-_]?token|password|client[-_]?secret|authorization)["']?\s*[:=]\s*["']?(?:bearer\s+)?[\w+./=-]{12,}/i.test(
      bytes.toString('utf8'),
    )
  )
    throw new Error('Strategy contains a credential in ' + name);
}

export function strategyFile(
  path: string,
  bytes: Buffer,
  mode = 0o644,
): FileTreeFile {
  validateFileTreePath(path, new Set());
  checkContent(path, bytes, secretValues());
  return { path, mode, base64: bytes.toString('base64') };
}

/** Discovery and execution must use the same entry for shared-source exports. */
export async function strategyEntry(directory: string): Promise<string> {
  const layout = join(directory, layoutFile);
  if (!(await exists(layout))) return join(directory, 'policy.ts');
  if (!(await lstat(layout)).isFile())
    throw new Error('Invalid Strategy layout');
  const data = object(JSON.parse(await readFile(layout, 'utf8')));
  const entry = string(data.entry);
  validateFileTreePath(entry, new Set());
  if (!/(?:^|\/)policy\.ts$/.test(entry) || entry.split('/').some(privateFile))
    throw new Error('Strategy layout must select a public policy.ts');
  return resolve(directory, entry);
}

/** Include only explicitly selected source roots and keep their relative layout. */
export async function readStrategyFiles(
  path: string,
  include: readonly string[] = [],
  exclude: readonly string[] = [],
  systemPaths: readonly string[] = [],
  diagnoseResources?: ReadonlySet<string>,
): Promise<SourceLayout> {
  const directory = await directSourcePath(resolve(path));
  if (!directory || !(await lstat(directory)).isDirectory())
    throw new Error('policy.path must be a directory without symbolic links');
  const layout = join(directory, layoutFile);
  const entry = await strategyEntry(directory);
  const sources = include.map((name) => resolve(directory, name));
  const builtin = containsPath(builtins, directory);
  if (builtin) {
    for (const item of [
      'shared.ts',
      'parameter/search.ts',
      'skill-search.ts',
      ...(directory === join(builtins, 'gym-rsi')
        ? ['wikiskill/proposer.md']
        : []),
    ]) {
      const source = resolve(builtins, item);
      if (await exists(source)) sources.push(source);
    }
  }
  const roots = [directory];
  let base = directory;
  for (const source of sources) {
    const root = await directSourcePath(source);
    if (!root) throw new Error('Strategy source cannot be a symbolic link');
    roots.push(root);
    while (!containsPath(base, root)) {
      const parent = dirname(base);
      if (parent === base)
        throw new Error('Strategy sources must share a filesystem root');
      base = parent;
    }
  }
  // The Recipe and the registered Policy may use different Windows names for
  // the same directory. Compare excluded resources in the source namespace.
  if (process.platform === 'win32') {
    systemPaths = await Promise.all(systemPaths.map(canonicalDestinationPath));
    if (diagnoseResources)
      diagnoseResources = new Set(
        await Promise.all(
          Array.from(diagnoseResources, canonicalDestinationPath),
        ),
      );
  }
  const seen = new Set<string>();
  const files: FileTreeFile[] = [];
  const secrets = secretValues();
  const visit = async (file: string): Promise<void> => {
    if (seen.has(file) || systemPaths.some((base) => containsPath(base, file)))
      return;
    // Doctor may inspect the selected Strategy within a misplaced baseline.
    // Explicit includes must not pull in the rest of that baseline.
    if (diagnoseResources && !containsPath(directory, file))
      for (const root of diagnoseResources)
        if (containsPath(root, file)) return;
    seen.add(file);
    const path = local(base, file);
    const rel = local(directory, file);
    if (
      path.split('/').some(privateFile) ||
      file === layout ||
      /^\.strategy-.*\.mjs$/.test(path.split('/').at(-1)!) ||
      (builtin &&
        (/(?:^|\/)preset\.ts$/.test(path) || /\.(?:d\.ts|js|map)$/.test(path)))
    )
      return;
    if (
      rel &&
      exclude.some(
        (pattern) => matchesGlob(rel, pattern) || matchesGlob(path, pattern),
      )
    )
      return;
    const info = await lstat(file);
    if (info.isSymbolicLink())
      throw new Error('Strategy symbolic link rejected: ' + path);
    if (info.isDirectory()) {
      for (const name of (await readdir(file)).sort())
        await visit(join(file, name));
      return;
    }
    if (!info.isFile()) throw new Error('Unsupported Strategy source: ' + path);
    const bytes = await readFile(file);
    checkContent(path, bytes, secrets);
    files.push({
      path,
      mode: info.mode & 0o777,
      base64: bytes.toString('base64'),
    });
  };
  for (const root of roots) await visit(root);
  const name = local(base, entry);
  if (!/(?:^|\/)policy\.ts$/.test(name) || !files.some((f) => f.path === name))
    throw new Error('Strategy directory requires policy.ts');
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { entry: name, tree: { kind: 'file-tree', files } };
}

export function strategyLayout(source: StrategySource): SourceLayout {
  const { schemaVersion, entry, tree, revision, policyId, ...extra } =
    source.manifest;
  if (
    schemaVersion !== directoryStrategyFormat ||
    typeof entry !== 'string' ||
    !/(?:^|\/)policy\.ts$/.test(entry) ||
    revision !==
      'revision-' + digest({ schemaVersion, entry, tree, policyId, ...extra })
  )
    throw new Error('Invalid Strategy source or revision digest');
  const files = parseFileTree(tree);
  if (!files.files.some((f) => f.path === entry))
    throw new Error('Strategy entry missing');
  const secrets = secretValues();
  for (const file of files.files) {
    if (file.path.split('/').some(privateFile))
      throw new Error('Private Strategy file ' + file.path);
    checkContent(file.path, Buffer.from(file.base64, 'base64'), secrets);
  }
  return { entry, tree: files };
}

export async function materializeStrategy(
  layout: SourceLayout,
  to: string,
): Promise<void> {
  for (const file of layout.tree.files) {
    const path = join(to, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(file.base64, 'base64'), { flag: 'wx' });
    await chmod(path, file.mode);
  }
}

export async function exportStrategyDirectory(
  source: StrategySource,
  to: string,
): Promise<{
  directory: string;
  revision: string;
  policyId: string;
  digest: string;
}> {
  const layout = strategyLayout(source);
  const directory = resolve(to);
  const revision = string(source.manifest.revision);
  const policyId = string(source.manifest.policyId);
  await mkdir(dirname(directory), { recursive: true });
  await mkdir(directory);
  try {
    await materializeStrategy(layout, directory);
    if (layout.entry !== 'policy.ts')
      await writeFile(
        join(directory, layoutFile),
        JSON.stringify({ entry: layout.entry }, null, 2) + '\n',
        { flag: 'wx' },
      );
    return { directory, revision, policyId, digest: digest(source.manifest) };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
