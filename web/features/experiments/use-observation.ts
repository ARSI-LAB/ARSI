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

import { QueryCache } from '../../api/query-cache';
import { usePolling, type QueryState } from '../../hooks/use-polling';
import { useCallback, useMemo } from 'react';
import { readObservation, type Page } from '../../api/observation-client';
import { readAllObservationPages } from '../../api/read-all-pages';

export type { QueryState } from '../../hooks/use-polling';
const queryCaches = new WeakMap<object, unknown>();
function parserCache<T>(parse: (raw: unknown) => T): QueryCache<T> {
  let cache = queryCaches.get(parse);
  if (!cache) {
    cache = new QueryCache<T>();
    queryCaches.set(parse, cache);
  }
  // A parser's identity owns exactly its return type.
  return cache as QueryCache<T>;
}
export function cachedObservation<T>(
  key: string,
  parse: (raw: unknown) => T,
): T | undefined {
  return parserCache(parse).peek(key);
}
export function useObservation<T>(
  path: string | null,
  parse: (raw: unknown) => T,
  interval: number | null = 4000,
  cacheCompleted = false,
  options?: { cache: false },
): QueryState<T> {
  const load = useCallback(
    (signal: AbortSignal) => readObservation(path ?? '', parse, signal),
    [path, parse],
  );
  const cache = useMemo(() => parserCache(parse), [parse]);
  // A response fetched while running must never be promoted to permanent reuse.
  return usePolling(
    path === null ? null : cacheCompleted ? `completed:${path}` : path,
    load,
    interval,
    options?.cache === false ? null : cache,
    cacheCompleted ? Infinity : (interval ?? 15000),
  );
}
export function useAllObservations<T>(
  path: string | null,
  parse: (raw: unknown) => Page<T>,
  interval: number | null = 15000,
): QueryState<Page<T>> {
  const load = useCallback(
    (signal: AbortSignal) => readAllObservationPages(path ?? '', parse, signal),
    [path, parse],
  );
  const cache = useMemo(() => parserCache(parse), [parse]);
  return usePolling(
    path ? `all:${path}` : null,
    load,
    interval,
    cache,
    interval ?? 15000,
  );
}
