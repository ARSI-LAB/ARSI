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

import type { FactStore } from '../../contracts/index.js';
export class MissingStateCheckpoint extends Error {
  constructor(
    readonly path: string,
    readonly snapshotRef: string,
    cause: unknown,
  ) {
    super('Unavailable committed State checkpoint: ' + path, { cause });
  }
}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export class PolicyCheckpoints {
  constructor(
    private readonly facts: FactStore,
    private readonly id: string,
  ) {}
  /** One serial writer per capability. A pending boundary can be delivered again after a restart. */
  async triggerHit(
    kind: 'memory' | 'reflection',
    boundary: string,
    generation?: string,
  ): Promise<number> {
    const collection = 'policy-trigger-checkpoints';
    const key = `${this.id}.${kind}`;
    let count = 0;
    try {
      const prior = await this.facts.read(collection, key);
      if (
        prior.experimentId !== this.id ||
        prior.kind !== kind ||
        typeof prior.boundary !== 'string' ||
        typeof prior.hits !== 'number' ||
        !Number.isSafeInteger(prior.hits) ||
        prior.hits < 1
      ) {
        throw new Error('Invalid Policy trigger checkpoint');
      }
      if (prior.boundary === boundary) return prior.hits;
      if (generation === prior.generation) count = prior.hits;
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const hits = count + 1;
    await this.facts.write(collection, key, {
      experimentId: this.id,
      kind,
      boundary,
      ...(generation ? { generation } : {}),
      hits,
    });
    return hits;
  }
}
