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

import { addAbortListener } from 'node:events';
import { OperationRejectedError } from '../../contracts/runtime/errors.js';

interface Slot {
  active: Set<string>;
  waiting: Map<string, () => void>;
}

/** Bindings are independent. Track calls that block their parent and queued
 * calls that need a busy slot, including cycles between two top-level calls. */
export class BindingSlots {
  private readonly slots = new Map<string, Slot>();
  private readonly children = new Map<string, Set<string>>();
  private readonly blockers = new Map<string, Set<string>>();

  private blocked(holders: Set<string>): boolean {
    // A parent needs all its children to finish. A queued child needs only
    // one holder to finish. Eliminate runnable parents until no more can run.
    const blocked = new Set(this.children.keys());
    let before: number;
    do {
      for (const id of holders) if (!blocked.has(id)) return false;
      before = blocked.size;
      for (const id of blocked) {
        const canFinish = [...this.children.get(id)!].every((child) => {
          if (blocked.has(child)) return false;
          const busy = this.blockers.get(child);
          return !busy || [...busy].some((holder) => !blocked.has(holder));
        });
        if (canFinish) blocked.delete(id);
      }
    } while (blocked.size < before);
    return true;
  }

  async acquire(
    binding: string,
    limit: number | undefined,
    id: string,
    parent: string,
    signal: AbortSignal,
  ): Promise<() => void> {
    signal.throwIfAborted();
    const slot = this.slots.get(binding) ?? {
      active: new Set<string>(),
      waiting: new Map<string, () => void>(),
    };
    this.slots.set(binding, slot);
    const children = this.children.get(parent) ?? new Set<string>();
    children.add(id);
    this.children.set(parent, children);
    const detach = () => {
      children.delete(id);
      if (!children.size) this.children.delete(parent);
      if (!slot.active.size && !slot.waiting.size) this.slots.delete(binding);
    };
    try {
      if (limit !== undefined && slot.active.size >= limit) {
        this.blockers.set(id, slot.active);
        if (this.blocked(slot.active))
          throw new OperationRejectedError(
            'Circular wait for binding ' +
              binding +
              ' (concurrency ' +
              limit +
              ')',
          );
        await new Promise<void>((resolve, reject) => {
          const listener = addAbortListener(signal, () => {
            slot.waiting.delete(id);
            this.blockers.delete(id);
            reject(signal.reason);
          });
          slot.waiting.set(id, () => {
            listener[Symbol.dispose]();
            this.blockers.delete(id);
            slot.active.add(id);
            resolve();
          });
        });
      } else slot.active.add(id);
    } catch (error) {
      this.blockers.delete(id);
      detach();
      throw error;
    }
    return () => {
      slot.active.delete(id);
      const next = slot.waiting.entries().next().value;
      if (next) {
        slot.waiting.delete(next[0]);
        next[1]();
      }
      detach();
    };
  }
}
