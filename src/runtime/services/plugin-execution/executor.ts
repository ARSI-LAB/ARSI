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

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import type {
  JsonObject,
  JsonValue,
  IsolationRequest,
  OperationDefinition,
} from '../../../contracts/index.js';
import { object, strings, digest } from '../../../shared/json.js';
import { validate, parseConfig } from '../../../shared/schema.js';
import {
  processIsolation,
  requireIsolation,
  type IsolationReport,
} from './isolation.js';
import {
  metadata,
  verifyPluginArtifact,
  type Bundle,
  type Metadata,
  type PluginArtifact,
  type WorkerCall,
} from './artifact.js';
import {
  copyData,
  inPluginScope,
  interruptible,
  type PluginEnvironment,
} from './proxy.js';

export type WorkerScope = {
  binding: string;
  experimentId: string;
  config: JsonObject;
  timeoutMs: number;
  execution?: IsolationRequest;
};
export type PluginWorker = {
  readonly healthy: boolean;
  pid: number;
  digest: string;
  execute(call: WorkerCall): Promise<JsonValue>;
  dispose(): Promise<void>;
};
export interface PluginExecutor {
  probe(
    request: IsolationRequest,
    signal: AbortSignal,
  ): Promise<IsolationReport>;
  test(
    bundle: Bundle,
    scope: WorkerScope,
    signal: AbortSignal,
    samples: { input: JsonValue; output?: JsonValue }[],
  ): Promise<Metadata>;
  prepare(
    artifact: PluginArtifact,
    scope: WorkerScope,
    signal: AbortSignal,
  ): Promise<PluginWorker>;
}
export const cooperative: IsolationRequest = {
  trust: 'cooperative',
  minimumIsolation: [],
};
export async function verifyBackend(
  request: IsolationRequest,
  signal: AbortSignal,
  expected?: IsolationReport,
  provider = pluginExecutor,
): Promise<IsolationReport> {
  const actual = await provider.probe(request, signal);
  requireIsolation(request, actual);
  if (expected && digest(actual) !== digest(expected))
    throw new Error('Execution isolation configuration changed');
  return actual;
}
const source = import.meta.url.endsWith('.ts');
const extension = source ? 'ts' : 'js';
async function withDeadline<T>(
  parent: AbortSignal,
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  parent.throwIfAborted();
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new DOMException('Plugin timeout', 'TimeoutError')),
    ms,
  );
  try {
    return await run(AbortSignal.any([parent, deadline.signal]));
  } finally {
    clearTimeout(timer);
  }
}

type PluginModule = {
  definition: OperationDefinition;
  tests: (() => Promise<{ default: unknown }>)[];
};

/** A fresh module URL gives each binding its own module state without changing process.cwd(). */
async function loadInstance(
  bundle: Bundle,
  scope: WorkerScope,
  signal: AbortSignal,
  artifact?: PluginArtifact,
) {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-plugin-'));
  try {
    const alias = join(dir, 'node_modules', 'arsi');
    await mkdir(alias, { recursive: true });
    const dependencies = object(bundle.lock.dependencies);
    if (Object.keys(object(dependencies.npm)).length) {
      const { prepareDependencies } = await import('./dependencies.js');
      await prepareDependencies(dir, dependencies);
    }
    for (const path of strings(dependencies.resources)) {
      if (
        !Object.hasOwn(bundle.files, path) ||
        path
          .split('/')
          .some(
            (part) =>
              !/^[-.\w]+$/.test(part) ||
              ['..', '.', 'node_modules'].includes(part),
          )
      )
        throw new Error('Unsafe resource path');
      const target = join(dir, 'dist', path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bundle.files[path], { flag: 'wx' });
    }
    await mkdir(join(dir, 'dist'), { recursive: true });
    await Promise.all([
      writeFile(
        join(dir, 'dist/plugin.mjs'),
        bundle.code + '\n//# sourceMappingURL=plugin.mjs.map\n',
      ),
      writeFile(join(dir, 'dist/plugin.mjs.map'), bundle.map),
      writeFile(
        join(alias, 'package.json'),
        JSON.stringify({
          type: 'module',
          exports: { './contracts': './contracts.mjs' },
        }),
      ),
      writeFile(
        join(alias, 'contracts.mjs'),
        'export * from ' +
          JSON.stringify(
            new URL('../../../contracts/index.' + extension, import.meta.url)
              .href,
          ),
      ),
    ]);
    await verifyBackend(
      scope.execution ?? cooperative,
      signal,
      bundle.isolation,
    );
    signal.throwIfAborted();
    const environment: PluginEnvironment = {
      directory: dir,
      binding: scope.binding,
      experimentId: scope.experimentId,
      preview: !artifact,
      resources: Object.freeze(
        Object.fromEntries(
          strings(dependencies.resources).map((name) => [
            name,
            bundle.files[name]!,
          ]),
        ),
      ),
    };
    const entry = pathToFileURL(join(dir, 'dist', 'plugin.mjs')).href;
    const { definition, tests }: PluginModule = await withDeadline(
      signal,
      scope.timeoutMs,
      (s) => interruptible(s, () => import(entry)),
    );
    if (
      !definition ||
      typeof definition.create !== 'function' ||
      !Array.isArray(tests)
    )
      throw new Error('Missing OperationDefinition');
    const { id, contract, configSchema, capabilities, concurrency } =
      definition;
    const meta = metadata(
      structuredClone({
        id,
        contract,
        configSchema,
        capabilities,
        ...(concurrency ? { concurrency } : {}),
      }),
    );
    if (artifact && digest(artifact.metadata) !== digest(meta))
      throw new Error('Plugin metadata mismatch');
    const config = parseConfig(meta.configSchema, scope.config);
    const operation = await withDeadline(signal, scope.timeoutMs, (s) =>
      inPluginScope(
        environment,
        { id: 'create', signal: s, input: null },
        async (context) => {
          const instance = await definition.create(config, context);
          if (
            !instance ||
            typeof instance.execute !== 'function' ||
            typeof instance.dispose !== 'function'
          )
            throw new Error('Invalid plugin operation');
          if (context.signal.aborted) {
            await instance.dispose();
            context.signal.throwIfAborted();
          }
          return instance;
        },
      ),
    );
    const active = new Map<string, Promise<JsonValue>>();
    const lifetime = new AbortController();
    let cleanup: Promise<void> | undefined;
    let retired = false;
    const close = async () => {
      lifetime.abort(new Error('Plugin disposed'));
      try {
        await Promise.allSettled(active.values());
        await withDeadline(
          new AbortController().signal,
          Math.min(1000, scope.timeoutMs),
          (s) => interruptible(s, () => operation.dispose()),
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    };
    const worker: PluginWorker = {
      get healthy() {
        return !retired && !lifetime.signal.aborted;
      },
      pid: process.pid,
      digest: artifact?.digest ?? bundle.inputDigest,
      dispose: () => (cleanup ??= close()),
      async execute(call) {
        if (!worker.healthy) throw new Error('Plugin disposed or retired');
        if (!call.id || active.has(call.id))
          throw new Error('Invalid or duplicate plugin call id');
        if (active.size >= 128)
          throw new Error('Too many pending plugin calls');
        const input = copyData(call.input);
        validate(meta.contract.input_schema, input, 'plugin input');
        const parent = AbortSignal.any([call.signal, lifetime.signal]);
        const work = withDeadline(parent, scope.timeoutMs, async (signal) => {
          try {
            const output = await inPluginScope(
              environment,
              { ...call, signal, input },
              async (ctx) => copyData(await operation.execute(input, ctx)),
            );
            signal.throwIfAborted();
            validate(meta.contract.output_schema, output, 'plugin output');
            return output;
          } finally {
            if (signal.aborted) retired = true;
          }
        });
        active.set(call.id, work);
        try {
          return await work;
        } finally {
          active.delete(call.id);
        }
      },
    };
    return {
      worker,
      meta,
      test: () =>
        withDeadline(signal, scope.timeoutMs, (s) =>
          inPluginScope(
            environment,
            { id: 'test', signal: s, input: null },
            async (ctx) => {
              for (const load of tests) {
                ctx.signal.throwIfAborted();
                const test = (await load()).default;
                if (typeof test !== 'function')
                  throw new Error('Test requires a default function');
                ctx.signal.throwIfAborted();
                await test(operation, ctx);
              }
            },
          ),
        ),
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
export const pluginExecutor: PluginExecutor = {
  async probe(_request, signal) {
    signal.throwIfAborted();
    return processIsolation();
  },
  async test(bundle, scope, signal, samples) {
    const { worker, meta, test } = await loadInstance(bundle, scope, signal);
    try {
      await test();
      for (const [i, sample] of samples.entries()) {
        const value = await worker.execute({
          id: String(i),
          input: sample.input,
          signal,
        });
        if (
          sample.output !== undefined &&
          digest(value) !== digest(sample.output)
        )
          throw new Error('Incorrect sample output ' + i);
      }
      return meta;
    } finally {
      await worker.dispose();
    }
  },
  async prepare(artifact, scope, signal) {
    const owned = structuredClone(artifact);
    verifyPluginArtifact(owned);
    return (await loadInstance(owned, structuredClone(scope), signal, owned))
      .worker;
  },
};
