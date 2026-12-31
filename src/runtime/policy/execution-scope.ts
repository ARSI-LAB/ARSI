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

import { AsyncLocalStorage } from 'node:async_hooks';

/** Owns the managed work admitted by one Policy run, including nested callbacks. */
export class ExecutionScope {
  private readonly stack = new AsyncLocalStorage<readonly Promise<void>[]>();
  private readonly active = new Set<Promise<void>>();
  private coordinator?: {
    callers: readonly Promise<void>[];
    done: Promise<void>;
    publishing: boolean;
  };
  private failure?: { error: unknown };
  private closed = false;
  readonly retirement = new Error('Strategy execution has retired');

  constructor(
    private readonly signal: AbortSignal,
    private readonly idle: () => Promise<void> | undefined,
  ) {}

  get retired(): boolean {
    return this.closed;
  }
  get coordinating(): Promise<void> | undefined {
    return this.coordinator?.done;
  }
  retire(): void {
    this.closed = true;
  }
  async close(): Promise<void> {
    this.retire();
    // Another branch may have failed while a boundary was already writing
    // a checkpoint or preparing a replacement. Let its owner finish cleanup.
    if (this.coordinator?.publishing)
      await Promise.allSettled([this.coordinator.done]);
  }
  fail(error: unknown): void {
    this.failure ??= { error };
  }
  live(): void {
    if (this.closed) throw this.retirement;
    this.signal.throwIfAborted();
    if (this.failure) throw this.failure.error;
  }

  admit(): void {
    this.live();
    if (!this.coordinator) return;
    const parent = this.stack.getStore()?.at(-1);
    // A detached task can inherit the async context of a finished callback.
    if (
      !parent ||
      !this.active.has(parent) ||
      this.coordinator.callers.includes(parent)
    )
      throw new Error('Cannot start new work during Strategy coordination');
  }

  async run<T>(body: () => T | Promise<T>): Promise<T> {
    this.admit();
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.active.add(done);
    try {
      const value = await this.stack.run(
        [...(this.stack.getStore() ?? []), done],
        body,
      );
      this.live();
      return value;
    } finally {
      this.active.delete(done);
      release();
    }
  }

  async coordinate(body: () => Promise<void>): Promise<void> {
    this.live();
    if (this.coordinator)
      throw new Error('Strategy coordination is already in progress');
    const callers = this.stack.getStore() ?? [];
    const request = {
      callers,
      publishing: false,
      done: Promise.resolve().then(async () => {
        await this.drain(callers);
        this.live();
        request.publishing = true;
        await body();
        this.live();
      }),
    };
    this.coordinator = request;
    try {
      await request.done;
    } catch (error) {
      if (!this.closed) this.fail(error);
      throw error;
    } finally {
      this.coordinator = undefined;
    }
  }

  /** Checkpoints exclude the callers awaiting them. Retirement waits for everyone. */
  async drain(callers: readonly Promise<void>[] = []): Promise<void> {
    for (;;) {
      const pending = [...this.active].filter(
        (task) => !callers.includes(task),
      );
      if (!pending.length) break;
      await Promise.all(pending);
    }
    await this.idle();
  }
}
