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

import { collectDependencies, prepareDependencies } from './dependencies.js';
import { mkdtemp, realpath, rm, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as esbuild from 'esbuild';
import type {
  JsonValue,
  JsonObject,
  IsolationRequest,
} from '../../../contracts/index.js';
import { freezeSnapshot, digest } from '../../../shared/json.js';
import { cooperative, verifyBackend, pluginExecutor } from './executor.js';
import type { PluginArtifact } from './artifact.js';
export { verifyPluginArtifact, type PluginArtifact } from './artifact.js';
export type BuildInput = {
  files: Record<string, string>;
  entry?: string;
  npm?: Record<string, string>;
  resources?: string[];
  config?: JsonObject;
  timeoutMs?: number;
  execution?: IsolationRequest;
  samples?: { input: JsonValue; output?: JsonValue }[];
};
const require = createRequire(import.meta.url);
const contracts = fileURLToPath(
  new URL(
    '../../../contracts/index.' +
      (import.meta.url.endsWith('.ts') ? 'ts' : 'd.ts'),
    import.meta.url,
  ),
);
const lock = {
  apiVersion: 'arsi.plugin/in-process-v1',
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
  typescript: ts.version,
  esbuild: esbuild.version,
  format: 'esm',
  target: 'es2022',
  strict: true,
};
export function pluginInputDigest(input: BuildInput): string {
  return digest({
    files: input.files,
    config: input.config ?? {},
    entry: input.entry ?? 'index.ts',
    samples: input.samples ?? [],
    lock,
    dependencies: collectDependencies(input),
  });
}
function checkSources(files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    if (
      typeof body !== 'string' ||
      path
        .split('/')
        .some(
          (part) =>
            !/^[-.a-zA-Z_0-9]+$/.test(part) ||
            ['.', '..', 'node_modules'].includes(part),
        )
    )
      throw new Error('Invalid plugin path ' + path);
  }
}
function typecheck(root: string, names: string[]): void {
  const program = ts.createProgram(
    names.map((n) => join(root, n)),
    {
      noEmit: true,
      strict: true,
      resolveJsonModule: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      types: ['node'],
      typeRoots: [
        dirname(dirname(require.resolve('@types/node/package.json'))),
      ],
      paths: { 'arsi/contracts': [contracts] },
    },
  );
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length)
    throw new Error(
      diagnostics
        .slice(0, 8)
        .map((d) => {
          const at = d.file?.getLineAndCharacterOfPosition(d.start ?? 0);
          const path = d.file ? relative(root, d.file.fileName) : 'plugin';
          return (
            path +
            ':' +
            ((at?.line ?? 0) + 1) +
            ' TS' +
            d.code +
            ' ' +
            ts.flattenDiagnosticMessageText(d.messageText, ' ')
          );
        })
        .join('\n')
        .slice(0, 4096),
    );
}
export async function buildPlugin(
  request: BuildInput,
  signal: AbortSignal,
  onTiming?: (timing: { buildMs: number; testMs: number }) => Promise<void>,
): Promise<PluginArtifact> {
  signal.throwIfAborted();
  const started = performance.now();
  const input = structuredClone(request);
  const {
    files,
    entry = 'index.ts',
    config = {},
    samples = [],
    execution = cooperative,
    timeoutMs = 10000,
  } = input;
  const isolation = await verifyBackend(execution, signal);
  checkSources(files);
  if (!Object.hasOwn(files, entry) || !entry.endsWith('.ts'))
    throw new Error('Missing TypeScript entry');
  // Give esbuild the same physical base for the generated loader and source files.
  const root = await mkdtemp(join(await realpath(tmpdir()), 'arsi-build-'));
  try {
    const dependencies = collectDependencies(input);
    const names = dependencies.modules;
    await prepareDependencies(root, dependencies);
    for (const name of [...names, ...dependencies.resources]) {
      const dest = join(root, name);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, files[name], { flag: 'wx' });
    }
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    typecheck(root, names);
    signal.throwIfAborted();
    const tests = names
      .filter((p) => p.endsWith('.test.ts'))
      .map((p) => '()=>import(' + JSON.stringify('./' + p) + ')');
    const result = await esbuild.build({
      stdin: {
        contents:
          'import * as mod from ' +
          JSON.stringify('./' + entry) +
          '; export const definition = mod.default ?? Object.values(mod).find(v=>v&&typeof v.create==="function"); export const tests=[' +
          tests.join(',') +
          '];',
        resolveDir: root,
        sourcefile: 'loader.ts',
      },
      absWorkingDir: root,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: lock.target,
      outfile: 'dist/plugin.mjs',
      sourcemap: 'external',
      write: false,
      external: ['arsi/contracts', ...Object.keys(dependencies.npm)],
      logLevel: 'silent',
    });
    const output = (name: string) =>
      result.outputFiles.find((f) => basename(f.path) === name)!.text;
    const bundle = freezeSnapshot({
      files,
      code: output('plugin.mjs'),
      map: output('plugin.mjs.map'),
      lock: { ...lock, dependencies, entry },
      inputDigest: pluginInputDigest(input),
      sourceDigest: digest(files),
      isolation,
    });
    const testing = performance.now();
    const metadata = await pluginExecutor.test(
      bundle,
      {
        binding: 'preview',
        experimentId: 'test',
        config,
        execution,
        timeoutMs,
      },
      signal,
      samples,
    );
    await onTiming?.({
      buildMs: testing - started,
      testMs: performance.now() - testing,
    });
    const contents = { ...bundle, metadata };
    return freezeSnapshot({ ...contents, digest: digest(contents) });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
