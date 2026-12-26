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

import type { JsonValue, PluginGrant } from '../../../contracts/index.js';
import type { PluginArtifact, WorkerCall } from './artifact.js';
import {
  cooperative,
  pluginExecutor,
  verifyBackend,
  type PluginWorker,
  type WorkerScope,
} from './executor.js';

type Job = {
  call: WorkerCall;
  resolve: (result: JsonValue) => void;
  reject: (error: unknown) => void;
  cancel: () => void;
};
type Loaded = (worker: PluginWorker) => Promise<void>;
/** One scheduler per version. Wait for other calls to settle before replacing a cancelled plugin instance. */
export class ResidentWorker {
  private worker?: PluginWorker;
  private readonly stop = new AbortController();
  private readonly active = new Set<Promise<void>>();
  private readonly queue: Job[] = [];
  private replacing?: Promise<void>;
  private closed?: Promise<void>;
  private constructor(
    private readonly artifact: PluginArtifact,
    private readonly scope: WorkerScope,
    private readonly limit: number,
    private readonly loaded: Loaded,
  ) {}
  static async start(
    artifact: PluginArtifact,
    scope: WorkerScope,
    grant: PluginGrant,
    signal: AbortSignal,
    loaded: Loaded,
  ): Promise<ResidentWorker> {
    const limit = Math.min(
      artifact.metadata.concurrency?.maxInFlight ?? 1,
      grant.maxInFlight ?? Infinity,
    );
    if (!Number.isSafeInteger(limit) || limit <= 0)
      throw new Error('Invalid plugin concurrency');
    const instance = new ResidentWorker(artifact, scope, limit, loaded);
    instance.worker = await instance.prepare(signal);
    return instance;
  }
  private async prepare(signal: AbortSignal): Promise<PluginWorker> {
    const instance = await pluginExecutor.prepare(
      this.artifact,
      this.scope,
      signal,
    );
    try {
      await this.loaded(instance);
      signal.throwIfAborted();
      return instance;
    } catch (error) {
      await instance.dispose();
      throw error;
    }
  }
  execute(call: WorkerCall): Promise<JsonValue> {
    const signal = AbortSignal.any([
      this.stop.signal,
      call.signal,
      AbortSignal.timeout(this.scope.timeoutMs),
    ]);
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const job: Job = {
        call: { ...call, signal },
        resolve,
        reject,
        cancel: () => {
          const i = this.queue.indexOf(job);
          if (i >= 0) {
            this.queue.splice(i, 1);
            reject(signal.reason);
          }
        },
      };
      this.queue.push(job);
      signal.addEventListener('abort', job.cancel, { once: true });
      this.pump();
    });
  }
  private pump(): void {
    const worker = this.worker;
    if (this.stop.signal.aborted || this.replacing || !worker) return;
    if (!worker.healthy) {
      this.replacing = this.replace(worker)
        .catch((error) => this.stop.abort(error))
        .finally(() => {
          this.replacing = undefined;
          this.pump();
        });
      return;
    }
    while (this.queue.length && this.active.size < this.limit) {
      const job = this.queue.shift()!;
      job.call.signal.removeEventListener('abort', job.cancel);
      const task = this.run(worker, job.call)
        .then(job.resolve, job.reject)
        .finally(() => {
          this.active.delete(task);
          this.pump();
        });
      this.active.add(task);
    }
  }
  private async run(
    worker: PluginWorker,
    call: WorkerCall,
  ): Promise<JsonValue> {
    try {
      await verifyBackend(
        this.scope.execution ?? cooperative,
        call.signal,
        this.artifact.isolation,
      );
    } catch (error) {
      if (!call.signal.aborted) await this.dispose();
      throw error;
    }
    call.signal.throwIfAborted();
    return worker.execute(call);
  }
  private async replace(worker: PluginWorker): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled([...this.active]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.min(1500, this.scope.timeoutMs));
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    await worker.dispose();
    if (!this.stop.signal.aborted)
      this.worker = await this.prepare(this.stop.signal);
  }
  dispose = (): Promise<void> => {
    if (!this.closed) {
      this.stop.abort(new Error('Plugin stopped'));
      this.closed = (async () => {
        await this.replacing;
        await this.worker?.dispose();
      })();
    }
    return this.closed;
  };
}
