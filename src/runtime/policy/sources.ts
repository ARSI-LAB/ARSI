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

import type { JsonObject } from '../../contracts/index.js';
import { object, strings } from '../../shared/json.js';
import type { ExecutionFrame } from './continuation.js';

/** Track producer visits, never their values. A whole-State read joins all visible fields. */
export class PolicySources {
  private readonly outputs = new Map<string, string[]>();
  private readonly fields = new Map<string, string[]>();

  read(
    parts: readonly string[],
    frames: readonly ExecutionFrame[],
    state: JsonObject,
  ): string[] {
    const [root, key] = parts;
    if (root === 'state') {
      const names = key ? [key] : Object.keys(state);
      return names.flatMap((name) => this.fields.get(name) ?? []);
    }
    if (root === 'steps' && key) {
      for (let index = frames.length - 1; index >= 0; index--) {
        const frame = frames[index]!;
        if (frame.declared.has(key))
          return this.outputs.get(frame.path + '/' + key) ?? [];
      }
    }
    return [];
  }

  write(
    patch: JsonObject,
    reads: Map<string, Set<string>>,
    control: readonly string[],
  ): void {
    for (const name of Object.keys(patch))
      this.fields.set(name, [
        ...new Set([...control, ...(reads.get(name) ?? [])]),
      ]);
  }

  commit(
    path: string,
    output: Iterable<string>,
    stateful: boolean,
  ): JsonObject {
    const sources = [...output];
    this.outputs.set(path, sources);
    return {
      sources,
      ...(stateful ? { fieldSources: Object.fromEntries(this.fields) } : {}),
    };
  }

  restore(path: string, record: JsonObject): void {
    this.outputs.set(path, strings(record.sources ?? []));
    if (record.fieldSources !== undefined) {
      this.fields.clear();
      for (const [key, value] of Object.entries(object(record.fieldSources)))
        this.fields.set(key, strings(value));
    }
  }
}
