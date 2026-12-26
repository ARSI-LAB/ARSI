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

import { RuntimeContext } from '../../../contracts/runtime/context.js';
import type {
  JsonObject,
  JsonValue,
  Candidate,
  AgentOutput,
} from '../../../contracts/index.js';
import { object, string, json } from '../../../shared/json.js';
import type { WorkerCall } from './artifact.js';

/** No host objects are shared across the dynamic plugin API. */
export function copyData<T extends JsonValue>(value: T): T {
  json(value);
  if (Buffer.byteLength(JSON.stringify(value)) > 8 * 1024 * 1024)
    throw new Error('Plugin message size exceeded');
  return structuredClone(value);
}

/** Cancellation closes our side of an async call. Synchronous plugin code shares the event loop. */
export async function interruptible<T>(
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  let cancel!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return run();
      }),
      aborted,
    ]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export type PluginEnvironment = {
  binding: string;
  experimentId: string;
  directory: string;
  resources: Readonly<Record<string, string>>;
  preview: boolean;
};

/** Keep each authority bound to one invocation, even if a later call reuses its ID. */
export async function inPluginScope<T>(
  env: PluginEnvironment,
  call: WorkerCall,
  run: (context: RuntimeContext) => Promise<T>,
): Promise<T> {
  const end = new AbortController();
  const signal = AbortSignal.any([call.signal, end.signal]);
  const pending = new Set<Promise<JsonValue>>();
  const request = async (
    method: string,
    args: JsonValue[],
    callback?: (execution: JsonObject) => Promise<void>,
  ): Promise<JsonValue> => {
    signal.throwIfAborted();
    if (env.preview && method === 'readEvidence') return [];
    if (!call.service) throw new Error('Denied plugin service ' + method);
    if (pending.size >= 128)
      throw new Error('Too many pending plugin requests');
    const work = call.service(method, copyData(args), callback, signal);
    pending.add(work);
    try {
      const value = await work;
      signal.throwIfAborted();
      return copyData(value);
    } finally {
      pending.delete(work);
    }
  };
  const context = new RuntimeContext().extend({
    bindingId: env.binding,
    experimentId: env.experimentId,
    callId: call.id,
    idempotencyKey: call.id,
    signal,
    cleanup: signal,
    directory: env.directory,
    pluginResources: env.resources,
    grantedServices: Object.freeze([...(call.grantedServices ?? [])]),
    artifacts: {
      putJson: async (value) => {
        json(value);
        return string(await request('putArtifact', [value]));
      },
      readJson: (ref) => request('readArtifact', [ref]),
      async capture() {
        throw new Error('Unsupported plugin API artifacts.capture');
      },
      async materialize() {
        throw new Error('Unsupported plugin API artifacts.materialize');
      },
    },
    callAgentTool: (name, input) => request('agentTool', [name, input]),
    readEvidence: (refs, options) =>
      request('readEvidence', options ? [refs, options] : [refs]),
    readCandidate: async (ref) => {
      const data = object(await request('readCandidate', [ref]));
      const result: Candidate = {
        ref: string(data.ref),
        parentRef: data.parentRef === null ? null : string(data.parentRef),
        artifactRef: string(data.artifactRef),
        experimentId: string(data.experimentId),
      };
      return result;
    },
    readMeasurement: async (ref) =>
      object(await request('readMeasurement', [ref])),
    recordMeasurement: async (measurement) =>
      string(await request('recordMeasurement', [measurement])),
    applicationMetadata: async () =>
      object(await request('applicationMetadata', [])),
    application: async (input) =>
      object(await request('proposeCandidate', [input])),
    invoke: (binding, input) => request('invoke', [binding, input]),
    invokeAgent: async (binding, input, options) => {
      if (options)
        throw new Error('Unsupported invokeAgent delivery callbacks');
      return object(
        await request('invokeAgent', [binding, input]),
      ) as AgentOutput;
    },
    async withInstance<R>(
      candidateRef: string,
      capability: string,
      use: (execution: JsonObject) => Promise<R>,
    ): Promise<R> {
      let started = false;
      let completed: { value: R } | undefined;
      await request(
        'withInstance',
        [candidateRef, capability],
        async (execution) => {
          if (started) throw new Error('Expired instance callback');
          started = true;
          completed = {
            value: await interruptible(signal, () => use(copyData(execution))),
          };
        },
      );
      if (!completed) throw new Error('Instance callback was not delivered');
      return completed.value;
    },
  });
  try {
    return await interruptible(signal, () => run(context));
  } finally {
    end.abort();
    // Give host callbacks a chance to release leases. A stalled host service
    // must not hold the scheduler indefinitely after authority expires.
    if (pending.size) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 125);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
  }
}
