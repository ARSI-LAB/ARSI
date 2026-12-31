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

export interface GymClientOptions {
  baseUrl: string;
  intervalMs?: number;
  timeoutMs?: number;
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

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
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
    const timeout = AbortSignal.timeout(30 * 1000);
    const response = await fetch(this.baseUrl + path, {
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

export function stringOrNull(value: JsonValue | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

export function numberOrNull(value: JsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function integerOrNull(value: JsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : null;
}

export function booleanOrNull(value: JsonValue | undefined): boolean | null {
  return typeof value === 'boolean' ? value : null;
}
