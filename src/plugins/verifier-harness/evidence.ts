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
  AgentDeliveryOptions,
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import { recordSchema } from '../../contracts/models/measurement.js';
import { object, string } from '../../shared/json.js';
import type { VerifierConfig } from './schema.js';

type Settings = VerifierConfig['rollout'];
export type Rollout = {
  facts: {
    measurementRef: string;
    taskId: string;
    score: number | null;
    passed: boolean | null;
    definitionRef: JsonValue;
    attemptId: JsonValue;
    executionStatus: JsonValue;
    scoreStatus: JsonValue;
    toolCalls: number | null;
  };
  evidence: JsonObject;
  grading: JsonObject;
  traceCoverage: JsonObject;
  steps: number[];
  checks: string[];
  query?: AgentDeliveryOptions['query'];
};

function rows(raw: unknown): JsonObject[] {
  return Array.isArray(raw) ? raw.map((v) => object(v)) : [];
}
function fields(raw: JsonValue | undefined): JsonObject {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}
function excerpt(text: string, max: number): string {
  const bytes = Buffer.from(text);
  return bytes.length <= max
    ? text
    : new TextDecoder().decode(bytes.subarray(0, max - 16)) + ' [truncated]';
}
// A long command often defines inputs at the start and writes or checks output at the end.
function commandPreview(text: string, limit: number): string {
  const bytes = Buffer.from(text);
  const part = Math.floor((limit - 24) / 2);
  return (
    bytes.subarray(0, part).toString() +
    ' …[truncated]… ' +
    bytes.subarray(-part).toString()
  );
}

type TraceEvent = { step: number; event: JsonObject | string };
function compactDiagnostics(feedback: JsonObject, max: number): string {
  const lines = new Set<string>();
  const passed = new Set<string>();
  for (const d of rows(feedback.diagnostics)) {
    const prefix = [d.kind, d.code].filter(Boolean).join(' ');
    if (prefix) lines.add(prefix);
    for (const line of String(d.message).split(/\r?\n/)) {
      const test =
        /^.*?::test_atomic_check\[(.+)\]\s+(PASSED|FAILED)\s*(?:\[\s*\d+%\])?\s*$/.exec(
          line,
        );
      if (test?.[2] === 'PASSED') passed.add(test[1]);
      else if (line.trim()) lines.add(test ? 'FAILED ' + test[1] : line);
    }
  }
  // Keep diagnostics ahead of repetitive progress lines, including actual/expected errors.
  if (passed.size)
    lines.add('PASSED (' + passed.size + ' visible): ' + [...passed].join(' '));
  return excerpt([...lines].join('\n'), max);
}

function selectEvents(
  events: TraceEvent[],
  priorities: Map<number, number>,
  limit: number,
): TraceEvent[] {
  const selected: TraceEvent[] = [];
  // Shorten large arguments first. Only drop events when compact previews still do not fit.
  const size = (e: TraceEvent) => Buffer.byteLength(JSON.stringify(e)) + 1;
  for (const cap of [3072, 2048, 1280, 768, 640]) {
    if (events.reduce((s, e) => s + size(e), 0) <= limit) break;
    for (const e of events) {
      if (
        size(e) <= cap ||
        priorities.get(e.step) === 6 ||
        (typeof e.event === 'object' && e.event.preview !== undefined)
      )
        continue;
      const text =
        typeof e.event === 'string' ? e.event : JSON.stringify(e.event);
      e.event = commandPreview(text, cap - 64);
    }
  }
  // Interleave both ends within a priority class. Preserve the original numbers.
  const ordered = events.map((item, i) => ({
    item,
    edge: Math.min(i, events.length - 1 - i),
  }));
  ordered.sort(
    (a, b) =>
      (priorities.get(b.item.step) ?? 0) - (priorities.get(a.item.step) ?? 0) ||
      a.edge - b.edge,
  );
  for (const { item } of ordered) {
    const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > limit) continue;
    selected.push(item);
    limit -= bytes;
  }
  return selected.sort((a, b) => a.step - b.step);
}
function clean(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(clean);
  if (!value || typeof value !== 'object') return value;
  if (/thinking|reasoning/i.test(String(value.type))) return null;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/(thinking|reasoning|signature)/i.test(key))
      .map(([key, v]) => [key, clean(v)]),
  );
}

function trajectory(text: string, config: Settings, finalText: string | null) {
  const results = new Map<number, string>();
  const events: TraceEvent[] = [];
  const calls = new Map<string, number>();
  const priorities = new Map<number, number>();
  let filtered = 0,
    afterError = false;
  let skipped = 0,
    toolCalls = 0,
    step = 0,
    prompt = '';
  function visit(raw: unknown): void {
    if (Array.isArray(raw)) {
      raw.forEach(visit);
      return;
    }
    const row = object(raw);
    for (const key of ['steps', 'events', 'messages']) {
      if (Array.isArray(row[key])) {
        visit(row[key]);
        return;
      }
    }
    const message = fields(row.message);
    if (Array.isArray(message.content)) {
      visit(
        message.content.map((v) => ({
          ...fields(v),
          role: message.role ?? null,
        })),
      );
      return;
    }
    const tag =
      String(row.type ?? '') + ' ' + String(row.role ?? row.source ?? '');
    if (/thinking|reasoning/i.test(tag)) return;
    step++;
    const data = fields(row.data);
    if (row.type === 'start' && typeof data.prompt === 'string' && !prompt)
      prompt = data.prompt;
    const status = data.status ?? row.status ?? null;
    const failed =
      /fail|error/i.test(String(status)) ||
      !!(row.isError || data.isError || row.error || data.error);
    if (
      !failed &&
      ((row.type === 'status' &&
        ['step_start', 'step_end'].includes(String(data.phase ?? row.phase))) ||
        ['session', 'evaluator.model_usage'].includes(String(row.type)))
    ) {
      filtered++;
      return;
    }
    const result =
      /tool[_-]?(result|output|execution[_-]?end)|function_call_output| tool$/i.test(
        tag,
      );
    const call =
      !result &&
      /tool[_-]?(call|use|execution[_-]?start)|function_call/i.test(tag);
    if (call) toolCalls++;
    if (Array.isArray(row.tool_calls)) toolCalls += row.tool_calls.length;
    const event: JsonObject = {
      type: tag.trim(),
      ...(status !== null ? { status } : {}),
    };
    const callId =
      data.callId ?? row.callId ?? data.toolCallId ?? row.toolCallId;
    if (typeof callId === 'string') {
      if (call) calls.set(callId, step);
      const origin = calls.get(callId);
      if (result && origin) {
        event.callStep = origin;
        if (failed) priorities.set(origin, 5);
      }
    }
    for (const key of [
      'name',
      'tool',
      'toolName',
      'command',
      'arguments',
      'args',
      'input',
      'path',
      'phase',
      'tool_calls',
    ]) {
      const v = data[key] ?? row[key];
      if (v !== undefined) event[key] = clean(v);
    }
    if (!result) {
      const body =
        data.text ??
        row.text ??
        (typeof row.message === 'string' ? row.message : undefined) ??
        (typeof row.content === 'string' ? row.content : undefined);
      if (body !== undefined) event.text = body;
    }
    if (
      result ||
      row.observation != null ||
      data.result != null ||
      row.result != null
    ) {
      const content = clean(
        row.observation ??
          data.result ??
          row.result ??
          data.output ??
          row.output ??
          data.content ??
          row.content ??
          data.error ??
          row.error ??
          data.text ??
          row.text ??
          null,
      );
      event.resultOmitted = true;
      if (content !== null) {
        const body =
          typeof content === 'string' ? content : JSON.stringify(content);
        const {
          toolResults,
          previewChars,
          maxToolResultBytes,
          allowEvidenceLookup,
        } = config.trajectory;
        if (allowEvidenceLookup)
          results.set(step, excerpt(body, maxToolResultBytes));
        if (
          toolResults === 'preview' ||
          (failed && toolResults === 'errors-only')
        ) {
          // Bound work even for very large results and keep surrogate pairs intact.
          const prefix = Array.from(body.slice(0, 2 * previewChars))
            .slice(0, previewChars)
            .join('');
          event[failed ? 'error' : 'preview'] = prefix;
          if (prefix.length < body.length) event.truncated = true;
          delete event.resultOmitted;
        }
      }
    }
    if (finalText && event.text === finalText) {
      delete event.text;
      event.sameAsFinalText = true;
    }
    const compact: JsonObject =
      result && !failed && event.callStep && status === 'completed'
        ? { okFor: event.callStep }
        : event;
    if (event.preview !== undefined) compact.preview = event.preview;
    if (event.truncated) compact.truncated = true;
    const text = JSON.stringify(compact);
    const critical =
      /skill|assert|verify|validat|check|reopen|readback|save\(|write_file|核对|校验|回读|验证/i.test(
        text,
      );
    const priority = failed
      ? 6
      : afterError && call
        ? 5
        : row.type === 'final'
          ? 4
          : call && critical
            ? 3
            : call
              ? 2
              : result
                ? 0
                : 1;
    if (priority) priorities.set(step, priority);
    if (call) afterError = false;
    if (failed) afterError = true;
    const limit = Math.min(4096, Math.floor(config.maxEvidenceBytes / 6));
    events.push({
      step,
      event:
        Buffer.byteLength(text) > limit ? commandPreview(text, limit) : compact,
    });
  }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      skipped++;
      continue;
    }
    if (!parsed || typeof parsed !== 'object') {
      skipped++;
      continue;
    }
    visit(parsed);
  }
  const selected = selectEvents(
    events,
    priorities,
    config.maxEvidenceBytes / 2,
  );
  const steps = selected.map((e) => e.step);
  const query: AgentDeliveryOptions['query'] = {
    tool: {
      name: 'read_rollout_evidence',
      description:
        'Inspect the bounded result of one supplied step in this rollout.',
      inputSchema: recordSchema({ step: { type: 'integer', minimum: 1 } }),
    },
    async execute(input, signal): Promise<JsonValue> {
      signal.throwIfAborted();
      const id = input.step;
      return typeof id === 'number' && steps.includes(id) && results.has(id)
        ? { step: id, result: results.get(id)! }
        : { error: 'Result unavailable for this step' };
    },
  };
  return {
    prompt,
    trace: {
      events: selected,
      omitted: events.length - selected.length,
      filtered,
      skipped,
    },
    steps,
    toolCalls: events.length ? toolCalls : null,
    query:
      config.trajectory.allowEvidenceLookup && results.size ? query : undefined,
  };
}

// The SDK folds DSH start.data.prompt into the opening ATIF user step.
// Keep session.jsonl for step numbers and never forward the whole ATIF document.
function dshPrompt(
  paths: JsonObject[],
  files: JsonObject,
  taskId: string,
  attemptId: JsonValue | undefined,
): string {
  const file = paths.find((f) => fields(f.source).path === 'trajectory.json');
  if (!file) return '';
  const raw: unknown = JSON.parse(string(files[string(file.path)]));
  const doc = object(raw, 'DSH trajectory');
  if (
    doc.schema_version !== 'ATIF-v1.7' ||
    fields(doc.agent).name !== 'dsh' ||
    fields(doc.extra).task_id !== taskId ||
    (attemptId && doc.session_id !== attemptId) ||
    !Array.isArray(doc.steps)
  )
    return '';
  const start = fields(doc.steps[0]);
  const user = fields(doc.steps[1]);
  return start.source === 'system' &&
    fields(start.extra).type === 'start' &&
    user.source === 'user' &&
    typeof user.message === 'string'
    ? user.message
    : '';
}

export async function readRun(
  ctx: RuntimeContext,
  measurementRef: string,
  config: Settings,
): Promise<{
  tasks: Map<string, Rollout>;
  key: JsonValue;
  coverage: JsonValue;
}> {
  const measurement = await ctx.readMeasurement(measurementRef);
  const projection = object(
    await ctx.readEvidence([measurementRef], {
      view: 'training',
      format: 'files',
    }),
  );
  const [run] = rows(projection.measurements);
  const files = object(projection.files);
  const items = rows(run.items);
  if (!items.length || run.omittedItems)
    throw new Error('Verifier requires complete training item records');
  const tasks = new Map<string, Rollout>();
  const allEntries = rows(run.entries);
  for (const item of items) {
    const taskId = string(item.id);
    if (tasks.has(taskId)) throw new Error('Duplicate verifier task ' + taskId);
    const feedback = fields(item.evaluation);
    if (feedback.itemId !== undefined && feedback.itemId !== taskId)
      throw new Error('Verifier feedback task mismatch');
    const entries = allEntries.filter(
      (e) =>
        e.itemId === taskId &&
        (!feedback.attemptId ||
          !e.attemptId ||
          e.attemptId === feedback.attemptId),
    );
    const question = entries
      .filter((e) => e.taskInput === true)
      .flatMap((e) => rows(e.files))
      .find((f) => typeof f.path === 'string');
    const paths = entries
      .filter((e) => e.kind === 'trajectory' && !e.taskInput)
      .flatMap((e) => rows(e.files))
      .filter((f) => typeof f.path === 'string');
    const path =
      paths.find((f) => fields(f.source).path === 'trajectory.jsonl') ??
      paths.find(
        (f) =>
          !fields(f.source).path || fields(f.source).path === 'session.jsonl',
      );
    const final = entries
      .filter((e) => e.kind === 'final-text')
      .flatMap((e) => rows(e.files))
      .find((f) => typeof f.path === 'string');
    const finalText = final
      ? excerpt(
          String(files[string(final.path)]),
          Math.floor(config.maxEvidenceBytes / 8),
        )
      : null;
    const { prompt, trace, steps, toolCalls, query } = trajectory(
      path ? String(files[string(path.path)]) : '',
      config,
      finalText,
    );
    const taskPrompt = question
      ? string(files[string(question.path)])
      : prompt || dshPrompt(paths, files, taskId, feedback.attemptId);
    if (!taskPrompt.trim())
      throw new Error(
        'Missing public task prompt for ' +
          taskId +
          '. Enable evaluation.includeTaskAnswer on the Evaluator.',
      );
    const metric = fields(fields(item.metrics).score);
    const value = fields(metric.value).value;
    const score =
      metric.status === 'available' && typeof value === 'number' ? value : null;
    const facts = {
      measurementRef,
      taskId,
      score,
      passed: typeof feedback.passed === 'boolean' ? feedback.passed : null,
      definitionRef: metric.definitionRef ?? null,
      attemptId: feedback.attemptId ?? null,
      executionStatus: feedback.executionStatus ?? null,
      scoreStatus: feedback.scoreStatus ?? null,
      toolCalls,
    };
    const checks = rows(feedback.checks).sort(
      (a, b) => Number(b.status === 'fail') - Number(a.status === 'fail'),
    );
    const shown: JsonObject[] = [];
    let remaining = Math.floor(config.maxEvidenceBytes / 4);
    for (const check of checks) {
      const detail = {
        id: string(check.id),
        status: check.status,
        score: check.score,
        reason:
          typeof check.reason === 'string'
            ? excerpt(
                check.reason,
                Math.min(2048, Math.floor(config.maxEvidenceBytes / 8)),
              )
            : null,
      };
      const bytes = Buffer.byteLength(JSON.stringify(detail)) + 1;
      if (bytes > remaining) continue;
      shown.push(detail);
      remaining -= bytes;
    }
    const grading = {
      checks: shown,
      omittedChecks: checks.length - shown.length,
      checksComplete: feedback.checksComplete ?? null,
      truncated: feedback.truncated ?? null,
      passThreshold: feedback.passThreshold ?? null,
      diagnostics: excerpt(
        JSON.stringify(feedback.diagnostics ?? []),
        Math.floor(config.maxEvidenceBytes / 8),
      ),
    };
    const evidence = {
      measurementRef,
      taskId,
      score,
      passed: facts.passed,
      executionStatus: facts.executionStatus,
      scoreStatus: facts.scoreStatus,
      toolCalls,
      taskPrompt,
      trace,
      grading: {
        ...grading,
        diagnostics: compactDiagnostics(
          feedback,
          Math.floor(config.maxEvidenceBytes / 8),
        ),
        checks: shown.map(({ id, status, score, reason }, i) => ({
          status,
          ...(score !== null ? { score } : {}),
          ...(reason ? { reason } : {}),
          id: 'C' + (i + 1),
          label: string(id).replace(/^.*?::test_atomic_check\[(.*)\]$/, '$1'),
        })),
      },
      finalText,
    };
    tasks.set(taskId, {
      facts,
      evidence,
      grading,
      traceCoverage: {
        filtered: trace.filtered,
        omitted: trace.omitted,
        skipped: trace.skipped,
        shortenedSteps: trace.events
          .filter((e) => typeof e.event === 'string')
          .map((e) => e.step),
      },
      steps,
      checks: shown.map((c) => string(c.id)),
      query,
    });
  }
  return {
    tasks,
    key: measurement.comparisonKey,
    coverage: measurement.coverage,
  };
}
