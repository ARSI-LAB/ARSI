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

import { object, string } from '../../shared/json.js';

export type EditSnapshotItem =
  | { artifactRef: string; reason: string; note?: string; noteError?: string }
  | { error: string };

export function parseEditSnapshotItems(value: unknown): EditSnapshotItem[] {
  if (!Array.isArray(value))
    throw new Error('Expected Agent edit snapshot items');
  return value.map((entry) => {
    const item = object(entry);
    if (typeof item.error === 'string') return { error: item.error };
    if (typeof item.reason !== 'string')
      throw new Error('Expected Agent edit rationale');
    if (item.note !== undefined && typeof item.note !== 'string')
      throw new Error('Expected Agent edit note');
    return {
      artifactRef: string(item.artifactRef),
      reason: item.reason,
      ...(item.note === undefined ? {} : { note: item.note }),
      ...(item.noteError === undefined
        ? {}
        : { noteError: string(item.noteError) }),
    };
  });
}
