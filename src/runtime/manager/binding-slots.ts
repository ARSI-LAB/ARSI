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

  private blocked(
    id: string,
    target: string,
    visited = new Set<string>(),
  ): boolean {
    if (id === target) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    for (const child of this.children.get(id) ?? [])
      if (this.blocked(child, target, visited)) return true;
    const busy = this.blockers.get(id);
    return (
      !!busy?.size &&
      [...busy].every((other) => this.blocked(other, target, new Set(visited)))
    );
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
        if ([...slot.active].every((holder) => this.blocked(holder, id)))
          throw new OperationRejectedError(
            'Circular wait for binding ' +
              binding +
              ' (concurrency ' +
              limit +
              ')',
          );
        this.blockers.set(id, slot.active);
        await new Promise<void>((resolve, reject) => {
          const listener = addAbortListener(signal, () => {
            slot.waiting.delete(id);
            reject(signal.reason);
          });
          slot.waiting.set(id, () => {
            listener[Symbol.dispose]();
            slot.active.add(id);
            resolve();
          });
        });
      } else slot.active.add(id);
    } catch (error) {
      detach();
      throw error;
    } finally {
      this.blockers.delete(id);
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
