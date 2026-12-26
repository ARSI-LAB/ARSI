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
  AgentInput,
  JsonObject,
  RuntimeContext,
} from '../../../contracts/index.js';
import type { AgentTool } from '../../../contracts/plugin-types/agent.js';
import type { HarnessEvidenceRequest } from '../../../contracts/runtime/services.js';
import { digest, object } from '../../../shared/json.js';
import { evidenceIssue } from '../../../plugins/shared/evaluator-adapter/evidence-sdk.js';
import {
  page,
  type EvidenceSource,
  type EvidencePage,
} from '../../../plugins/shared/evaluator-adapter/evidence-source.js';
import {
  caseFacts,
  evidenceBytes,
  evidenceCases,
} from '../facts/harness-summary.js';
import {
  activeTools,
  runtimeTools,
  type RuntimeTools,
} from './runtime-tools.js';
import {
  evidenceDefinition,
  planEvidenceQuery,
  type EvidenceQuery,
} from './evidence-query.js';

const pending = Symbol('Admitted Harness evidence');
interface Pending {
  callId: string;
  agentRef: string;
  definition: AgentTool;
  key: string;
  tools: RuntimeTools;
}
type Caller = RuntimeContext & { [pending]?: Pending };

export function attachEvidenceReader(
  ctx: RuntimeContext,
  request: HarnessEvidenceRequest,
  sources: EvidenceSource[],
  summary: JsonObject,
  budget: number,
): RuntimeContext {
  const training = request.view !== 'execution';
  const maxTurns = !training && sources.length > 1 ? 3 : 4;
  const maxReads = 12;
  // SDK pages require at least 512 bytes. Keep room for the cursor and
  // binding of each case, plus one envelope and one single-case request.
  const pageMetadata = 128;
  const envelope = 96;
  const minPage = 512 + pageMetadata;
  const minBytes = minPage + envelope + 128;
  const compare =
    training &&
    sources.some(
      (a) =>
        a.comparisonKey &&
        sources.some(
          (b) =>
            a.candidate !== b.candidate && a.comparisonKey === b.comparisonKey,
        ),
    );
  const tool = evidenceDefinition(training, compare);
  const name = tool.name;
  const cases = evidenceCases(sources);
  const aliases = new Map(cases.map((c) => [c.id, c]));
  const summaryBytes = evidenceBytes(summary),
    toolBytes = evidenceBytes(tool);
  let spent = summaryBytes + toolBytes;
  if (!cases.length || spent + 1024 > budget) return ctx;
  const key = digest({
    version: 2,
    request,
    budget,
    tool,
    summary,
    scope: sources.map((v) => v.identity),
  });
  const seen = new Map<string, number>();
  const pages = new Map<string, EvidenceQuery>();
  const reads: JsonObject[] = [];
  const denied = { result: { status: 'denied' } };
  async function execute(
    args: JsonObject,
    offset: number,
    limit: number,
  ): Promise<EvidencePage> {
    const { op, id, other } = args;
    if (typeof op !== 'string') return denied;
    if (op === 'cases') {
      if (id !== undefined) {
        const item = typeof id === 'string' ? aliases.get(id) : undefined;
        return item
          ? page([caseFacts(item, sources.length > 1)], 0, 1)
          : denied;
      }
      const out = page(
        cases
          .slice(offset, offset + 6)
          .map((c) => caseFacts(c, sources.length > 1)),
        0,
        6,
      );
      out.result.total = cases.length;
      if (offset + 6 < cases.length) out.nextOffset = offset + 6;
      return out;
    }
    const c = typeof id === 'string' ? aliases.get(id) : undefined;
    if (!c) return denied;
    if (op === 'compare') {
      const b = typeof other === 'string' ? aliases.get(other) : undefined;
      if (!compare || !b || b.item.id !== c.item.id) return denied;
      return { result: await c.source.compare(c.item, b.source) };
    }
    return c.source.read(c.item, op, offset, args, limit);
  }

  async function readPage(
    { args, offset }: EvidenceQuery,
    position: number,
    limit: number,
    signal: AbortSignal,
    error?: JsonObject,
  ) {
    const start = performance.now();
    const query = digest({ args, offset });
    const repeated = seen.get(query);
    const bound =
      typeof args.id === 'string'
        ? aliases.get(args.id)?.source.binding
        : undefined;
    let answer: JsonObject;
    let nextOffset: number | undefined;
    if (error) answer = error;
    else if (repeated) {
      answer = { alreadyRead: repeated };
      const recorded = reads[repeated - 1].nextOffset;
      if (typeof recorded === 'number') nextOffset = recorded;
    } else {
      try {
        const out = await execute(args, offset, limit - pageMetadata);
        answer = out.result;
        nextOffset = out.nextOffset;
      } catch (e) {
        answer = { status: evidenceIssue(e, signal) };
      }
    }
    signal.throwIfAborted();
    ctx.signal.throwIfAborted();
    // Persist only a logical offset. Repeating an authorized query after
    // recovery issues a new cursor without sending the same page again.
    if (nextOffset !== undefined) {
      answer.next = digest({
        call: ctx.callId,
        view: request.view,
        query,
        offset: nextOffset,
        position,
      })
        .replace(/^sha256:/u, '')
        .slice(0, 16);
      answer.truncated = true;
    }
    if (!error && typeof args.id === 'string') {
      answer = { ...answer, id: args.id, ...bound };
    }
    if (evidenceBytes(answer) > limit) {
      answer = {
        status: 'too_large',
        truncated: true,
        ...(typeof args.id === 'string' && { id: args.id, ...bound }),
      };
      nextOffset = undefined;
    }
    const served =
      !error &&
      !repeated &&
      answer.status !== 'denied' &&
      answer.status !== 'invalid_query' &&
      answer.status !== 'too_large';
    return {
      args,
      query,
      answer,
      served,
      nextOffset,
      elapsedMs: Math.round(performance.now() - start),
    };
  }

  let turn = Symbol();
  let lastTurn: symbol | undefined;
  let turns = 0;
  let closed = false;
  function room(): boolean {
    return !closed && reads.length < maxReads && budget - spent >= minBytes;
  }

  async function dispatch(
    input: JsonObject,
    validate: (value: unknown) => void,
    signal: AbortSignal,
    current: symbol,
  ): Promise<JsonObject> {
    ctx.signal.throwIfAborted();
    signal.throwIfAborted();
    const inputBytes = evidenceBytes(input);
    const limit = Math.min(4096, budget - spent - inputBytes);
    const nextTurn = turns + Number(lastTurn !== current);
    if (!room() || nextTurn > maxTurns)
      return { status: 'budget_exhausted', stop: true };
    // A malformed request can itself exceed the remaining byte allowance.
    // Close the reader even when no page can be admitted to the journal.
    if (limit < 128) {
      closed = true;
      return { status: 'budget_exhausted', stop: true };
    }
    const plan = planEvidenceQuery(input, validate, pages, aliases);
    const requested = 'queries' in plan ? plan.queries : [];
    // Reserve space once for the envelope and the stop signal. A batch
    // never gets a fresh 4 KiB allowance for each item.
    const error =
      'error' in plan
        ? plan.error
        : requested.length > maxReads - reads.length ||
            limit < requested.length * minPage + envelope
          ? {
              status: 'invalid_query',
              hint: 'Reduce the number of cases to fit the remaining budget.',
            }
          : undefined;
    const queries = error ? [{ args: {}, offset: 0 }] : requested;
    const pageLimit = Math.floor((limit - envelope) / queries.length);
    const results = [];
    const cancel = () => sources.forEach((source) => source.abort());
    signal.addEventListener('abort', cancel, { once: true });
    try {
      for (const entry of queries)
        results.push(
          await readPage(
            entry,
            reads.length + results.length,
            pageLimit,
            signal,
            error,
          ),
        );
    } finally {
      signal.removeEventListener('abort', cancel);
    }
    signal.throwIfAborted();
    ctx.signal.throwIfAborted();
    const output: JsonObject =
      results.length === 1
        ? { ...results[0].answer }
        : { items: results.map((r) => r.answer) };
    output.remainingReads = maxReads - reads.length - results.length;
    output.remainingTurns = maxTurns - nextTurn;
    if (
      !output.remainingReads ||
      !output.remainingTurns ||
      budget - spent - inputBytes - evidenceBytes(output) < minBytes
    )
      output.stop = true;
    const outputBytes = evidenceBytes(output);
    if (outputBytes > limit) {
      closed = true;
      return { status: 'budget_exhausted', stop: true };
    }
    // Charge the exact serialized request and response once. The first
    // member owns the batch envelope and all shared parameters.
    let chargedInput = inputBytes,
      chargedOutput = outputBytes;
    const records = results.map((r, i) => {
      const inBytes = i ? Buffer.byteLength(JSON.stringify(r.args.id)) : 0;
      const outBytes = i ? evidenceBytes(r.answer) : 0;
      chargedInput -= inBytes;
      chargedOutput -= outBytes;
      return {
        op: r.args.op ?? 'invalid',
        query: r.query,
        turn: nextTurn,
        inputBytes: inBytes,
        outputBytes: outBytes,
        served: r.served,
        ...(r.served &&
          r.nextOffset !== undefined && { nextOffset: r.nextOffset }),
        status: r.answer.status ?? (r.answer.alreadyRead ? 'repeated' : 'ok'),
        result: digest(r.answer),
        truncated: r.answer.truncated === true,
        elapsedMs: r.elapsedMs,
      };
    });
    records[0].inputBytes = chargedInput;
    records[0].outputBytes = chargedOutput;
    for (const [i, r] of results.entries()) {
      if (r.served) seen.set(r.query, reads.length + i + 1);
      if (typeof r.answer.next === 'string' && r.nextOffset !== undefined)
        pages.set(r.answer.next, { args: r.args, offset: r.nextOffset });
    }
    reads.push(...records);
    lastTurn = current;
    turns = nextTurn;
    spent += inputBytes + outputBytes;
    return output;
  }

  const metadata = (): JsonObject => ({
    harnessEvidence: {
      key,
      spent,
      turns,
      ...(closed && { closed }),
      summaryBytes,
      toolBytes,
      reads: structuredClone(reads),
    },
  });
  // Runtime serializes calls in each round. Also serialize across overlapping
  // rounds so no two pages can spend the same remaining allowance.
  let previous = Promise.resolve();
  const tools: RuntimeTools = {
    replayKey: key,
    checkpointOnFileDelivery: true,
    handles: (n) => n === name,
    beginTurn() {
      turn = Symbol();
    },
    available: (n) => n !== name || (room() && turns < maxTurns),
    checkpoint: metadata,
    receiptMetadata: metadata,
    restoreReceipt(value) {
      if (value.harnessEvidence === undefined) return;
      const prior = object(value.harnessEvidence);
      if (
        prior.key !== key ||
        typeof prior.spent !== 'number' ||
        prior.spent > budget ||
        (prior.closed !== undefined && prior.closed !== true) ||
        (closed && prior.closed !== true) ||
        !Array.isArray(prior.reads) ||
        prior.reads.length > maxReads ||
        typeof prior.turns !== 'number' ||
        !Number.isSafeInteger(prior.turns) ||
        prior.turns > maxTurns
      )
        throw new Error('Invalid Harness query receipt');
      const restored = prior.reads.map((r) => object(r));
      if (
        (restored.at(-1)?.turn ?? 0) !== prior.turns ||
        restored.some(
          (r, i) =>
            (i === 0
              ? r.turn !== 1
              : r.turn !== restored[i - 1].turn &&
                r.turn !== Number(restored[i - 1].turn) + 1) ||
            [r.inputBytes, r.outputBytes, r.nextOffset ?? 1].some(
              (v) => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1,
            ),
        )
      )
        throw new Error('Invalid Harness query accounting');
      const expected = restored.reduce(
        (n, r) => n + Number(r.inputBytes) + Number(r.outputBytes),
        summaryBytes + toolBytes,
      );
      if (
        expected !== prior.spent ||
        prior.spent < spent ||
        prior.turns < turns ||
        restored.length < reads.length
      )
        throw new Error('Inconsistent Harness query budget');
      spent = prior.spent;
      turns = prior.turns;
      closed = prior.closed === true;
      lastTurn = undefined;
      reads.splice(0, reads.length, ...restored);
      pages.clear();
      seen.clear();
      for (const [i, r] of reads.entries())
        if (
          typeof r.query === 'string' &&
          r.served === true &&
          !seen.has(r.query)
        )
          seen.set(r.query, i + 1);
    },
    async execute(n, input, validate, signal) {
      if (n !== name) throw new Error('Unknown read tool');
      const current = turn;
      const result = previous.then(() =>
        dispatch(input, validate, signal, current),
      );
      previous = result.then(
        () => {},
        () => {},
      );
      return result;
    },
  };
  return ctx.extend({
    [pending]: {
      callId: ctx.callId,
      agentRef: request.agentRef,
      definition: tool,
      key,
      tools,
    },
  });
}

export function evidenceReader(
  ctx: Caller,
  agentRef: string,
  input: AgentInput,
): Pending | undefined {
  const reader = ctx[pending];
  return reader &&
    reader.callId === ctx.callId &&
    reader.agentRef === agentRef &&
    input.role === undefined &&
    input.capture?.length
    ? reader
    : undefined;
}

export function composeEvidenceReader(
  ctx: RuntimeContext,
  input: AgentInput,
  reader?: Pending,
) {
  if (!reader) return { context: ctx, input };
  const name = reader.definition.name;
  const old = activeTools(ctx);
  if (old?.handles(name) || input.tools?.some((t) => t.name === name))
    throw new Error('Duplicate Harness evidence tool');
  const add = reader.tools;
  const tools: RuntimeTools = old
    ? {
        project: old.project,
        checkpointOnFileDelivery: true,
        deliveryMetrics: old.deliveryMetrics,
        replayKey: digest([old.replayKey ?? null, reader.key]),
        handles: (n) => add.handles(n) || old.handles(n),
        beginTurn() {
          add.beginTurn?.();
          old.beginTurn?.();
        },
        available: (n) => (add.handles(n) ? add : old).available?.(n) ?? true,
        execute: (n, ...args) =>
          (add.handles(n) ? add : old).execute(n, ...args),
        checkpoint: (confirmed) => ({
          ...old.checkpoint?.(confirmed),
          ...add.checkpoint?.(confirmed),
        }),
        receiptMetadata: (binding, request) => ({
          ...old.receiptMetadata?.(binding, request),
          ...add.receiptMetadata?.(binding, request),
        }),
        restoreReceipt(meta) {
          old.restoreReceipt?.(meta);
          add.restoreReceipt?.(meta);
        },
      }
    : add;
  return {
    context: ctx.extend({ [runtimeTools]: tools }),
    input: { ...input, tools: [...(input.tools ?? []), reader.definition] },
  };
}
