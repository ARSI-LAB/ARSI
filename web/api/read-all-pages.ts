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

import { callSummaryPageLimit } from '../../src/shared/observation/pagination.js';
import { readObservation, type Page } from './observation-client.js';
/** Assemble a complete bounded collection. Never publish the first page as a full chart. */
export async function readAllObservationPages<T>(
  path: string,
  parse: (raw: unknown) => Page<T>,
  signal?: AbortSignal,
): Promise<Page<T>> {
  const limit = path.endsWith('/calls') ? callSummaryPageLimit : 100;
  const items: T[] = [];
  let offset = 0;
  let total: number | undefined;
  do {
    signal?.throwIfAborted();
    const separator = path.includes('?') ? '&' : '?';
    const page = await readObservation(
      `${path}${separator}offset=${offset}&limit=${limit}`,
      parse,
      signal,
    );
    if (page.total > 5000)
      throw new Error(
        'This view supports up to 5,000 records. No partial collection is shown.',
      );
    if (total !== undefined && page.total !== total)
      throw new Error(
        'Records changed while loading. Refresh to load a complete chart.',
      );
    total = page.total;
    items.push(...page.items);
    if (page.nextOffset === null) break;
    if (page.nextOffset <= offset || page.nextOffset !== items.length)
      throw new Error('Invalid chart pagination response');
    offset = page.nextOffset;
  } while (true);
  if (items.length !== total)
    throw new Error('Incomplete chart data. Refresh to try again.');
  return { items, total, nextOffset: null };
}
