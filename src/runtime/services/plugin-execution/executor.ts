import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type {
  JsonObject,
  JsonValue,
  IsolationRequest,
} from '../../../contracts/index.js';
import { object, string, strings, digest } from '../../../shared/json.js';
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
import { Peer } from './ipc.js';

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
  minimumIsolation: ['separateProcess'],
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
async function spawn(
  bundle: Bundle,
  scope: WorkerScope,
  signal: AbortSignal,
  artifact?: PluginArtifact,
) {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-worker-'));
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
    const child = fork(
      fileURLToPath(new URL('./worker.' + extension, import.meta.url)),
      [],
      {
        cwd: dir,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: {},
        execArgv: [
          '--enable-source-maps',
          ...(source ? ['--import', import.meta.resolve('tsx')] : []),
        ],
      },
    );
    const calls = new Map<
      string,
      WorkerCall & { session: string; pending: Set<Promise<JsonValue>> }
    >();
    const peer: Peer = new Peer(
      (message) => {
        if (child.connected)
          child.send(message, (error) => {
            if (error) peer.close(error);
          });
      },
      async (method, data) => {
        const { callId, args, session } = object(data);
        const call = calls.get(string(callId));
        if (!Array.isArray(args)) throw new Error('Invalid service parameters');
        if (!artifact && method === 'readEvidence') return [];
        if (!call?.service || call.session !== session || call.signal.aborted)
          throw new Error('Denied worker service ' + method);
        const work = call.service(
          method,
          args,
          (token, execution) =>
            peer.request('use', { session, token, execution }, call.signal),
          call.signal,
        );
        call.pending.add(work);
        try {
          return await work;
        } finally {
          call.pending.delete(work);
        }
      },
    );
    const closed = new Promise<void>((resolve) =>
      child.once('close', () => {
        peer.close(new Error('Plugin Worker exited'));
        resolve();
      }),
    );
    child.on('error', (e) => peer.close(e));
    child.on('message', (msg) => {
      void peer.receive(msg).catch((e) => {
        peer.close(e);
        child.kill('SIGKILL');
      });
    });
    const timed = (signal: AbortSignal) =>
      AbortSignal.any([signal, AbortSignal.timeout(scope.timeoutMs)]);
    let cleanup: Promise<void> | undefined;
    let hung = false;
    async function close(): Promise<void> {
      try {
        if (child.connected)
          await peer.request(
            'dispose',
            { id: 'dispose' },
            AbortSignal.timeout(Math.min(1000, scope.timeoutMs)),
          );
      } catch (error) {
        if (!hung) throw error;
      } finally {
        peer.close(new Error('Worker disposed'));
        if (child.exitCode === null && child.signalCode === null)
          child.kill('SIGKILL');
        await closed;
        await rm(dir, { recursive: true, force: true });
      }
    }
    const dispose = () => (cleanup ??= close());
    try {
      const meta = metadata(
        await peer.request(
          'open',
          {
            binding: scope.binding,
            experimentId: scope.experimentId,
            resources: Object.fromEntries(
              strings(dependencies.resources).map((path) => [
                path,
                bundle.files[path]!,
              ]),
            ),
          },
          timed(signal),
        ),
      );
      if (artifact && digest(artifact.metadata) !== digest(meta))
        throw new Error('Worker metadata mismatch');
      const config = parseConfig(meta.configSchema, scope.config);
      await peer.request('create', { id: 'create', config }, timed(signal));
      const worker: PluginWorker = {
        get healthy() {
          return !hung && !cleanup && child.connected;
        },
        pid: child.pid!,
        digest: artifact?.digest ?? bundle.inputDigest,
        dispose,
        async execute(call) {
          const { id, input } = call;
          validate(meta.contract.input_schema, input, 'plugin input');
          if (!id || calls.has(id))
            throw new Error('Invalid or duplicate worker call id');
          const end = new AbortController();
          const signal = AbortSignal.any([timed(call.signal), end.signal]);
          const session = randomUUID(),
            pending = new Set<Promise<JsonValue>>();
          calls.set(id, { ...call, session, signal, pending });
          try {
            const output = await peer.request(
              'execute',
              { id, input, session },
              signal,
              () => {
                hung = true;
              },
            );
            validate(meta.contract.output_schema, output, 'plugin output');
            return output;
          } finally {
            calls.delete(id);
            end.abort();
            await Promise.allSettled(pending);
          }
        },
      };
      return {
        worker,
        meta,
        test: () => peer.request('test', { id: 'test' }, timed(signal)),
      };
    } catch (error) {
      await dispose().catch(() => {});
      throw error;
    }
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
    const { worker, meta, test } = await spawn(bundle, scope, signal);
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
    verifyPluginArtifact(artifact);
    return (await spawn(artifact, scope, signal, artifact)).worker;
  },
};
