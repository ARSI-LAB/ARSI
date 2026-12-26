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
