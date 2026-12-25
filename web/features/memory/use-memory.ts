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

import { useCallback } from 'react';
import { usePolling, type QueryState } from '../../hooks/use-polling';
import { readMemory } from '../../api/memory-client';
import type {
  MemoryPage,
  MemoryQuery,
} from '../../../src/contracts/models/experience.js';

export function useMemory(
  { library, q, selected, offset }: MemoryQuery,
  live = false,
): QueryState<MemoryPage> {
  const params = new URLSearchParams();
  if (library) params.set('library', library);
  if (q) params.set('q', q);
  if (selected) params.set('selected', selected);
  if (offset) params.set('offset', String(offset));
  const path = 'api/memory?' + params;
  const load = useCallback(
    (signal: AbortSignal) => readMemory(path, signal),
    [path],
  );
  return usePolling(path, load, live ? 15000 : null, null, 0);
}
