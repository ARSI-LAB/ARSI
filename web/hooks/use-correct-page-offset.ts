import { useEffect } from 'react';
import { replaceRouteSelection } from '../app/use-route';

/** Replace an expired bookmark with the last available page, keeping its filters. */
export function useCorrectPageOffset(
  offset: number,
  total: number | undefined,
  pageSize = 50,
): boolean {
  const expired = total !== undefined && offset > 0 && offset >= total;
  useEffect(() => {
    if (expired && total !== undefined) {
      replaceRouteSelection({
        offset: Math.floor(Math.max(0, total - 1) / pageSize) * pageSize,
      });
    }
  }, [expired, total, offset, pageSize]);
  return expired;
}
