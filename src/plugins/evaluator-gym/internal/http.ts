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
    return this.send(
      path,
      'POST',
      JSON.stringify(body),
      'application/json',
      signal,
    );
  }

  postBinary(
    path: string,
    body: Uint8Array,
    contentType: string,
    signal: AbortSignal,
  ): Promise<JsonObject> {
    return this.send(
      path,
      'POST',
      body as unknown as BodyInit,
      contentType,
      signal,
    );
  }

  get(path: string, signal: AbortSignal): Promise<JsonObject> {
    return this.send(path, 'GET', undefined, undefined, signal);
  }

  private async send(
    path: string,
    method: 'GET' | 'POST',
    body: BodyInit | undefined,
    contentType: string | undefined,
    signal: AbortSignal,
  ): Promise<JsonObject> {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const response = await this.fetchImpl(this.baseUrl + path, {
      method,
      headers:
        contentType === undefined ? undefined : { 'content-type': contentType },
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.any([signal, timeout]),
    });
    const text = await response.text();
    if (!response.ok) throw new GymHttpError(path, response.status, text);
    return object(JSON.parse(text), `${path} response`);
  }
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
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
