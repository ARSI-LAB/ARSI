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

import type {
  AgentObservation,
  JsonObject,
  RuntimeContext,
} from '../../contracts/index.js';
import { asObject } from './evidence-window.js';

function tokens(values: JsonObject): number | undefined {
  const raw = values.total ?? values.usage ?? values.tokens ?? values;
  if (typeof raw === 'number')
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
  const data = asObject(raw);
  const total = data.totalTokens ?? data.total_tokens ?? data.total;
  if (typeof total === 'number' && Number.isSafeInteger(total) && total >= 0)
    return total;
  const input =
    data.input_tokens ?? data.inputTokens ?? data.prompt_tokens ?? data.input;
  const output =
    data.output_tokens ??
    data.outputTokens ??
    data.completion_tokens ??
    data.output;
  const cache = asObject(data.cache);
  const counts = [
    input,
    output,
    data.cache_read_input_tokens ?? data.cacheRead ?? cache.read ?? 0,
    data.cache_creation_input_tokens ?? data.cacheWrite ?? cache.write ?? 0,
  ];
  if (
    counts.every(
      (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0,
    )
  )
    return counts.reduce<number>((sum, n) => sum + Number(n), 0);
}

/** Only subtract cached reads that the backend actually reported. */
function cachedReads(values: JsonObject, total: number): number | undefined {
  const data = asObject(
    values.total ?? values.usage ?? values.tokens ?? values,
  );
  const cache = asObject(data.cache);
  const details = asObject(
    data.input_tokens_details ?? data.prompt_tokens_details,
  );
  const value =
    data.cachedInputTokens ??
    data.cache_read_input_tokens ??
    data.cacheRead ??
    cache.read ??
    details.cached_tokens;
  if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= total
  )
    return value;
}

/** Charge native totals once per reported increment, or only the increase of a cumulative counter. */
export class MemoryMeter {
  private readonly counters = new Map<
    string,
    { total: number; cached: number }
  >();
  private pending = 0;
  private cached: number | null = 0;
  private reported = false;
  private unknown = false;
  constructor(private readonly budget: MemoryBudget) {}
  observe(observation: AgentObservation, round: number): void {
    const { event } = observation;
    if (event.type !== 'usage.reported') return;
    const value = tokens(event.values);
    if (value === undefined) {
      this.unknown = true;
      return;
    }
    this.reported = true;
    const key = JSON.stringify([
      observation.runId,
      event.mode === 'incremental' ? round : null,
      event.scope,
      event.usageId,
    ]);
    const previous = this.counters.get(key) ?? { total: 0, cached: 0 };
    if (value <= previous.total) return;
    const cached = cachedReads(event.values, value);
    const delta = value - previous.total;
    this.pending += delta;
    if (
      cached === undefined ||
      cached < previous.cached ||
      cached - previous.cached > delta
    )
      this.cached = null;
    else if (this.cached !== null) this.cached += cached - previous.cached;
    this.counters.set(key, { total: value, cached: cached ?? 0 });
  }
  async settle(context: RuntimeContext): Promise<void> {
    const delta = this.pending;
    const unknown = this.unknown || !this.reported;
    this.pending = 0;
    this.reported = false;
    this.unknown = false;
    this.budget.used += delta;
    if (unknown || this.cached === null) this.budget.cached = null;
    else if (this.budget.cached !== null) this.budget.cached += this.cached;
    this.cached = 0;
    if (unknown) this.budget.unknownRounds++;
    if (delta) await context.charge('memoryTokens', delta);
  }
  beforeLaunch(): void {
    this.budget.check();
  }
}

export class MemoryBudget {
  constructor(
    readonly limit: number | undefined,
    public used = 0,
    public unknownRounds = 0,
    public cached: number | null = used ? null : 0,
  ) {}
  get uncached(): number | null {
    return this.cached === null || this.unknownRounds
      ? null
      : this.used - this.cached;
  }
  check(): void {
    if (this.limit === undefined) return;
    if (this.unknownRounds)
      throw new Error(
        'Dreaming token usage unavailable. Further dispatch stopped.',
      );
    if (this.used >= this.limit)
      throw new Error('Dreaming token budget exhausted.');
  }
}
