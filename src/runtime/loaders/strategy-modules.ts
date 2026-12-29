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

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { dirname, join, relative, isAbsolute, sep, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import type { StrategyDependencyPermission } from '../../contracts/recipe.js';
import type { JsonObject } from '../../contracts/json.js';
import type { FileTreeArtifact } from '../../contracts/models/file-tree.js';
import { canonical, object, string, digest } from '../../shared/json.js';
import { exists, strategyFile } from './strategy-files.js';

const execute = promisify(execFile);
const sdk = fileURLToPath(new URL('../../', import.meta.url));
const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const sdkModules = new Map([
  ['arsi/policy', join(sdk, 'contracts/typescript-policy' + extension)],
  ['arsi/contracts', join(sdk, 'contracts/index' + extension)],
  ['arsi', join(sdk, 'index' + extension)],
]);

const dependencyFields = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

function packageManifest(
  tree: FileTreeArtifact,
  entry: string,
): JsonObject | undefined {
  const file = packageFile(tree, entry, 'package.json');
  return file
    ? object(
        JSON.parse(Buffer.from(file.base64, 'base64').toString('utf8')),
        'Strategy package.json',
      )
    : undefined;
}

function installationInputs(manifest?: JsonObject): string {
  // Keep unknown installer settings and the order of conditional imports/exports.
  const fields = { ...manifest };
  for (const key of [
    'description',
    'keywords',
    'license',
    'author',
    'contributors',
    'homepage',
    'repository',
    'bugs',
    'funding',
    'private',
    'version',
  ])
    delete fields[key];
  // A package can resolve imports of its own name through its exports.
  if (fields.exports === undefined) delete fields.name;
  return JSON.stringify(
    Object.keys(fields)
      .sort()
      .map((key) => [
        key,
        dependencyFields.includes(key) ? canonical(fields[key]) : fields[key],
      ]),
  );
}

function packages(manifest: JsonObject): [string, string][] {
  const packages: [string, string][] = [];
  for (const group of dependencyFields)
    for (const [name, spec] of Object.entries(object(manifest[group] ?? {}))) {
      packages.push([name, string(spec, 'dependency ' + name)]);
    }
  return packages;
}

function packageFile(tree: FileTreeArtifact, entry: string, name: string) {
  return tree.files.find(
    (f) => f.path === join(dirname(entry), name).split(sep).join('/'),
  );
}

/** Validate the authorization before invoking the installer, including lock-only edits. */
export function checkDependencyEdit(
  tree: FileTreeArtifact,
  entry: string,
  permission: StrategyDependencyPermission,
  prior?: FileTreeArtifact,
): { frozen: boolean } {
  const declared = packageManifest(tree, entry);
  const lock = packageFile(tree, entry, 'pnpm-lock.yaml');
  let changed: string | undefined;
  if (prior) {
    if (lock?.base64 !== packageFile(prior, entry, 'pnpm-lock.yaml')?.base64)
      changed = 'pnpm-lock.yaml';
    else if (
      installationInputs(declared) !==
      installationInputs(packageManifest(prior, entry))
    )
      changed = 'package.json';
  }
  if (permission === 'locked' && changed)
    throw new Error(
      'permissions.dependencies: locked cannot change ' + changed,
    );
  const frozen = permission === 'locked' || !!(prior && !changed && lock);
  if (!declared) return { frozen };
  if (
    permission !== 'unrestricted' &&
    packageFile(tree, entry, 'pnpm-workspace.yaml')
  )
    throw new Error(
      'permissions.dependencies: pnpm-workspace.yaml requires unrestricted installation',
    );
  const deps = packages(declared);
  if (deps.length && permission === 'locked' && !lock)
    throw new Error('permissions.dependencies: locked requires pnpm-lock.yaml');
  if (permission === 'locked') {
    for (const [name, spec] of deps) {
      if (!/^(?:file|link):/.test(spec)) continue;
      const file = spec.slice(spec.indexOf(':') + 1).replaceAll('\\', '/');
      const path = posix.join(posix.dirname(entry), file);
      if (
        isAbsolute(file) ||
        path === '..' ||
        path.startsWith('../') ||
        !tree.files.some(
          (f) => f.path === path || f.path.startsWith(path + '/'),
        )
      )
        throw new Error('Locked dependency outside the Strategy: ' + name);
    }
  }
  if (permission === 'registry') {
    if (declared.pnpm || declared.resolutions || declared.devEngines)
      throw new Error(
        'permissions.dependencies: registry cannot override package resolution',
      );

    for (const [name, spec] of deps) {
      if (!/^[\w.+*~^<>=| -]+$/.test(spec))
        throw new Error(
          'permissions.dependencies: registry cannot install ' +
            name +
            ' from this source',
        );
    }
    if (
      lock &&
      /(?:tarball|directory|repo):\s*\S|(?:file|link|git\+https):/m.test(
        Buffer.from(lock.base64, 'base64').toString('utf8'),
      )
    )
      throw new Error(
        'permissions.dependencies: registry cannot use an external package source',
      );
  }
  return { frozen };
}

export async function installStrategyPackages(
  tree: FileTreeArtifact,
  entry: string,
  directory: string,
  permission: StrategyDependencyPermission,
  frozen: boolean,
  signal?: AbortSignal,
): Promise<void> {
  const manifest = packageManifest(tree, entry);
  if (!manifest) return;
  if (!packages(manifest).length && !packageFile(tree, entry, 'pnpm-lock.yaml'))
    return;
  const args = [
    'install',
    '--ignore-workspace',
    '--ignore-pnpmfile',
    frozen ? '--frozen-lockfile' : '--no-frozen-lockfile',
  ];
  if (permission !== 'unrestricted') args.push('--ignore-scripts');
  if (permission === 'registry' && !frozen) {
    // Regenerate from the manifest so a crafted lock cannot substitute tarballs.
    await rm(join(directory, 'pnpm-lock.yaml'), { force: true });
  }
  const pnpm = process.env.npm_execpath;
  const launcher =
    pnpm && /(?:^|[/\\])pnpm(?:\.[cm]?js)?$/.test(pnpm) ? pnpm : undefined;
  const env = {
    ...process.env,
    pnpm_config_manage_package_manager_versions: 'false',
  };
  const options = { cwd: directory, timeout: 120000, signal, env };
  try {
    if (launcher) {
      if (/\.[cm]?js$/.test(launcher))
        await execute(process.execPath, [launcher, ...args], options);
      else await execute(launcher, args, options);
    } else {
      // Standalone CLI invocations do not inherit the host's package manager.
      const path = join(
        sdk,
        extension === '.ts' ? '..' : '../..',
        'package.json',
      );
      const manager = string(
        object(JSON.parse(await readFile(path, 'utf8'))).packageManager,
      );
      try {
        await execute('corepack', [manager, ...args], options);
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'ENOENT'
          )
        )
          throw error;
        await execute('pnpm', args, options);
      }
    }
  } catch (error) {
    signal?.throwIfAborted();
    const code =
      error instanceof Error && 'code' in error
        ? String(error.code)
        : 'unknown';
    throw new Error('Strategy dependency installation failed (' + code + ')');
  }
  if (!frozen) {
    const prior = packageFile(tree, entry, 'pnpm-lock.yaml');
    if (prior) tree.files.splice(tree.files.indexOf(prior), 1);
    if (await exists(join(directory, 'pnpm-lock.yaml'))) {
      tree.files.push(
        strategyFile(
          join(dirname(entry), 'pnpm-lock.yaml').split(sep).join('/'),
          await readFile(join(directory, 'pnpm-lock.yaml')),
        ),
      );
      tree.files.sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      );
    }
  }
}

export async function checkStrategyTypes(
  directory: string,
  tree: FileTreeArtifact,
): Promise<void> {
  const { default: ts } = await import('typescript');
  const roots = tree.files
    .filter((f) => /\.[cm]?tsx?$/.test(f.path))
    .map((f) => join(directory, f.path));
  const program = ts.createProgram(roots, {
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
    types: ['node'],
    typeRoots: [
      dirname(
        dirname(fileURLToPath(import.meta.resolve('@types/node/package.json'))),
      ),
    ],
    paths: Object.fromEntries(
      [...sdkModules].map(([id, file]) => [
        id,
        [file.replace(/\.js$/, '.d.ts')],
      ]),
    ),
  });
  const diagnostics = roots.flatMap((path) => {
    const file = program.getSourceFile(path);
    if (!file)
      throw new Error('Missing Strategy module: ' + relative(directory, path));
    return [
      ...program.getSyntacticDiagnostics(file),
      ...program.getSemanticDiagnostics(file),
    ];
  });
  if (diagnostics.length)
    throw new Error(
      ts.formatDiagnostics(diagnostics.slice(0, 20), {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => directory,
        getNewLine: () => '\n',
      }),
    );
}

export interface StrategyModule {
  policy: unknown;
  bindings?: unknown;
}

/** Bundle one module graph per load, retaining native Node APIs and package imports. */
export async function bundleStrategy(
  root: string,
  entry: string,
  test?: string,
): Promise<Uint8Array> {
  const directory = dirname(join(root, entry));
  const hasBindings = await exists(join(directory, 'bindings.ts'));
  const manifest = join(directory, 'package.json');
  const declared = (await exists(manifest))
    ? new Map(packages(object(JSON.parse(await readFile(manifest, 'utf8')))))
    : new Map<string, string>();
  const result = await build({
    absWorkingDir: directory,
    stdin: {
      contents: test
        ? 'import ' +
          JSON.stringify(
            './' + relative(directory, join(root, test)).split(sep).join('/'),
          ) +
          ';'
        : "export {default as policy} from './policy.ts';" +
          (hasBindings
            ? "export {default as bindings} from './bindings.ts';"
            : ''),
      resolveDir: directory,
      sourcefile: 'strategy.ts',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    packages: 'external',
    logLevel: 'silent',
    sourcemap: 'inline',
    plugins: [
      {
        name: 'strategy-imports',
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) => {
            if (isBuiltin(args.path)) return;
            const builtin = sdkModules.get(args.path);
            if (builtin)
              return { path: pathToFileURL(builtin).href, external: true };
            if (!args.path.startsWith('.') && !isAbsolute(args.path)) {
              const name = args.path
                .split('/')
                .slice(0, args.path.startsWith('@') ? 2 : 1)
                .join('/');
              if (!declared.has(name))
                throw new Error('Undeclared Strategy package: ' + name);
              return;
            }
            const resolved = relative(root, join(args.resolveDir, args.path));
            if (
              isAbsolute(args.path) ||
              resolved === '..' ||
              resolved.startsWith('..' + sep)
            )
              throw new Error(
                'Strategy import outside selected sources: ' + args.path,
              );
          });
        },
      },
    ],
  });
  return result.outputFiles[0].contents;
}

export async function importStrategy(
  root: string,
  entry: string,
): Promise<StrategyModule> {
  const directory = dirname(join(root, entry));
  const bytes = await bundleStrategy(root, entry);
  const moduleFile = join(
    directory,
    '.strategy-' + digest(Buffer.from(bytes).toString('base64')) + '.mjs',
  );
  const temporary = moduleFile + '.' + randomUUID();
  try {
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, moduleFile);
  } finally {
    await rm(temporary, { force: true });
  }
  return import(pathToFileURL(moduleFile).href + '?instance=' + randomUUID());
}
