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

import type { JsonObject, JsonValue } from '../../../contracts/index.js';
import { object } from '../../../shared/json.js';

export interface GymHttpClientOptions {
  baseUrl: string;
  requestTimeoutMs?: number;
  fetch?: typeof fetch;
}

export class GymHttpError extends Error {
  constructor(
    readonly path: string,
    readonly statusCode: number,
    readonly body: string,
  ) {
    super(`Gym ${path} failed with HTTP ${statusCode}: ${body.slice(0, 300)}`);
    this.name = 'GymHttpError';
  }
}

export class GymHttpClient {
  private readonly baseUrl: string;
  private readonly requestTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GymHttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30 * 1000;
    this.fetchImpl = options.fetch ?? fetch;
  }

  post(
    path: string,
    body: JsonObject,
    signal: AbortSignal,
  ): Promise<JsonObject> {
    return this.request(path, 'POST', body, signal);
  }

  get(path: string, signal: AbortSignal): Promise<JsonObject> {
    return this.request(path, 'GET', undefined, signal);
  }

  private async request(
    path: string,
    method: 'GET' | 'POST',
    body: JsonObject | undefined,
    signal: AbortSignal,
  ): Promise<JsonObject> {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const response = await this.fetchImpl(this.baseUrl + path, {
      method,
      headers:
        body === undefined ? undefined : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([signal, timeout]),
    });
    const text = await response.text();
    if (!response.ok) throw new GymHttpError(path, response.status, text);
    return object(JSON.parse(text), `${path} response`);
  }
}

/** One deadline covers every wait and result request for an accepted Gym job. */
export function createPoll(
  signal: AbortSignal,
  intervalMs: number,
  timeoutMs: number,
  timeoutError: Error,
): <T>(request: (signal: AbortSignal) => Promise<T>) => Promise<T> {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => {
    signal.throwIfAborted();
    const ms = deadline - Date.now();
    if (ms <= 0) throw timeoutError;
    return ms;
  };
  return async (request) => {
    await sleep(Math.min(intervalMs, remaining()), signal);
    const ms = remaining();
    const controller = new AbortController();
    const pollSignal = AbortSignal.any([signal, controller.signal]);
    // Longer delays overflow Node timers. HTTP requests have their own shorter limit.
    const timer =
      ms <= 2_147_483_647
        ? setTimeout(() => controller.abort(timeoutError), ms)
        : undefined;
    try {
      const result = await request(pollSignal);
      remaining();
      return result;
    } catch (error) {
      pollSignal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function optionalObject(
  value: JsonValue | undefined,
): JsonObject | null {
  return value === undefined || value === null ? null : object(value);
}
