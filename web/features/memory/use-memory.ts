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
