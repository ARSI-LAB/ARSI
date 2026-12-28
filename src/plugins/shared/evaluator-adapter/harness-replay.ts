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

import { harnessCredentials } from './harness-credentials.js';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { cp, lstat, mkdir, writeFile, readdir } from 'node:fs/promises';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
  win32,
} from 'node:path';
import { stringify } from 'yaml';
import { runtimeRequest } from './runtime-sdk.js';
import { exportHarnessRuntime, solverArgumentKind } from 'arsi-evaluator';
import type { JsonObject } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import {
  parseEvaluatorConfig,
  type SdkEvaluatorConfig,
} from './configuration.js';
import { plain } from './data.js';

interface EvaluatedInstance {
  candidateRef: string;
  execution: JsonObject;
  signal: AbortSignal;
}

type Replay = { source: boolean; runtimeLock?: JsonObject } & (
  | EvaluatedInstance
  | { execution?: never }
);

function portable(value: unknown, field = ''): void {
  if (
    typeof value === 'string' &&
    (isAbsolute(value) || win32.isAbsolute(value))
  )
    throw new Error('Cannot replay an unresolved absolute path');
  if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) {
      if (key === 'args' && Array.isArray(child)) {
        const prefix = 'evaluation.solver.config.';
        const command =
          field === prefix + 'invocation'
            ? 'invocation'
            : field === prefix + 'runtime.entry'
              ? 'entry'
              : /^evaluation\.solver\.config\.runtime\.build\.\d+$/u.test(field)
                ? 'build'
                : undefined;
        if (command) {
          const executable = object(value).executable;
          child.forEach((arg, index) => {
            if (
              solverArgumentKind(command, executable, index) !== 'literal' ||
              typeof arg !== 'string'
            )
              portable(arg, field + '.args.' + index);
          });
          continue;
        }
      }
      portable(child, field ? field + '.' + key : key);
    }
}

// A replay is a byte copy. Hard links would make later user edits change previous calls.
export async function stage(
  source: string,
  root: string,
  target: string,
  signal?: AbortSignal,
): Promise<string> {
  const destination = resolve(root, target);
  if (resolve(source) !== destination) {
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await cp(source, destination, {
      mode: constants.COPYFILE_FICLONE,
      recursive: true,
      force: false,
      errorOnExist: true,
      async filter(path) {
        signal?.throwIfAborted();
        const stat = await lstat(path);
        if (!stat.isFile() && !stat.isDirectory())
          throw new Error(
            'Replay inputs must be ordinary files or directories',
          );
        if (
          /^(?:\.rsi|\.git|\.ssh|\.aws|\.env(?:\.(?!(?:example|sample|template)$).*)?|\.git-credentials|\.npmrc\.local|jobs-token|auth\.json|credentials(?:\.(?:json|ini|ya?ml|toml))?|[._]netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/iu.test(
            basename(path),
          )
        )
          throw new Error('Private state in replay inputs');
        return true;
      },
    });
  }
  return './' + target;
}

export async function inputDigest(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const info = await lstat(path);
  const hash = createHash('sha256');
  if (info.isFile()) {
    hash.update('file');
    for await (const block of createReadStream(path, { signal }))
      hash.update(block);
  } else if (info.isDirectory()) {
    hash.update('directory');
    for (const name of (await readdir(path)).sort())
      hash.update(
        JSON.stringify([name, await inputDigest(join(path, name), signal)]),
      );
  } else throw new Error('Invalid locked benchmark input');
  return hash.digest('hex');
}

/** Local benchmark paths are resolved relative to the user template. Keep explicit
 * environment references external and never follow host links into unrelated data. */
export async function stageBenchmark(
  config: JsonObject,
  root: string,
  signal?: AbortSignal,
  mode: 'lock' | 'replay' = 'replay',
  baseDirectory = process.cwd(),
  previous?: JsonObject,
): Promise<void> {
  const benchmark =
    typeof config.benchmark === 'string'
      ? {}
      : plain(plain(config.benchmark).config);
  const prior =
    typeof previous?.benchmark === 'string'
      ? {}
      : plain(plain(previous?.benchmark).config);
  async function copy(
    target: JsonObject,
    key: string,
    base: string,
    original: unknown,
  ) {
    if (target[key] === undefined) return;
    const path = string(target[key]);
    if (path.includes('${')) return;
    if (
      mode === 'lock' &&
      typeof original === 'string' &&
      isAbsolute(original)
    ) {
      if (
        (await inputDigest(original, signal)) !==
        (await inputDigest(resolve(baseDirectory, path), signal))
      )
        throw new Error(
          'Fixed benchmark input changed since the original run: ' + base,
        );
      target[key] = original;
      return;
    }
    const saved = await stage(
      resolve(baseDirectory, path),
      root,
      base + extname(path),
      signal,
    );
    target[key] = mode === 'lock' ? resolve(root, saved) : saved;
  }
  await copy(benchmark, 'localPath', 'dataset', prior.localPath);
  const source =
    typeof benchmark.source === 'string' ? {} : plain(benchmark.source);
  if (source.kind === 'local')
    await copy(
      source,
      'path',
      'tasks',
      typeof prior.source === 'string' ? undefined : plain(prior.source).path,
    );
  await copy(
    plain(config.deployment),
    'caFile',
    'ca',
    plain(previous?.deployment).caFile,
  );
}

/** Both SDK calls and export use a validated public Solver configuration. The caller
 * owns the directory. Once published, moving the YAML together with its inputs works
 * without the Application lease, Evaluator cache or ARSI records. */
export async function writeReplay(
  input: SdkEvaluatorConfig,
  root: string,
  options: Replay,
): Promise<string> {
  harnessCredentials(input);
  const config = object(structuredClone(input));
  const binding = object(object(config.evaluation).solver);
  const solver = object(binding.config);
  const resources = plain(solver.resources);
  const signal = options.execution ? options.signal : undefined;
  // A standalone AgentBench call may have no experiment definition. Preserve
  // an omitted Solver default until the SDK resolves it for that one call.
  if (
    options.runtimeLock ||
    options.source ||
    solver.runtime !== undefined ||
    !options.execution
  ) {
    const exported = await exportHarnessRuntime({
      ...runtimeRequest(
        config,
        string(binding.name),
        solver,
        root,
        signal,
        options.runtimeLock,
      ),
      destination: root,
      ...(options.source && {
        sourceDirectory: string(object(solver.runtime).path),
      }),
    });
    if (exported.runtime) solver.runtime = exported.runtime;
    else delete solver.runtime;
    if (exported.requirements?.length)
      await writeFile(
        join(root, 'runtime-requirements.json'),
        JSON.stringify(exported.requirements, null, 2) + '\n',
        { flag: 'wx', mode: 0o600, signal },
      );
  }
  if (resources.path !== undefined)
    resources.path = await stage(
      string(resources.path),
      root,
      'resources',
      signal,
    );
  await stageBenchmark(config, root, signal);
  config.output = { directory: './runs' };
  portable(config);
  const yaml = stringify(parseEvaluatorConfig(config), {
    lineWidth: 0,
    sortMapEntries: true,
  });
  const evaluatorSha256 = createHash('sha256').update(yaml).digest('hex');
  const flags = { mode: 0o600, flag: 'wx', signal };
  if (options.execution) {
    const { artifactDigest, resourceDigest } = options.execution;
    await writeFile(
      join(root, 'candidate.json'),
      JSON.stringify(
        {
          candidateRef: options.candidateRef,
          artifactRef: artifactDigest ?? null,
          resourceDigest: resourceDigest ?? null,
          ...(options.execution.resourceChanges
            ? { resourceChanges: options.execution.resourceChanges }
            : {}),
          evaluatorSha256,
        },
        null,
        2,
      ) + '\n',
      flags,
    );
  }
  await writeFile(join(root, 'evaluator.yaml'), yaml, flags);
  return evaluatorSha256;
}
