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

import type { JsonObject, JsonValue } from '../../../contracts/index.js';
import { fullEvidenceText } from '../../../shared/evidence-redaction.js';
import { object } from '../../../shared/json.js';

export function row(value: JsonValue | undefined): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? object(value)
    : {};
}
export function rows(value: JsonValue | undefined): JsonObject[] {
  return Array.isArray(value) ? value.map(row) : [];
}

// Never forward arbitrary SDK keys, identifiers, arrays or nested objects.
export function scalars(value: JsonObject, fields: string): JsonObject {
  const out: JsonObject = {};
  for (const field of fields.split(' ')) {
    const x = value[field];
    if (typeof x === 'number' || typeof x === 'boolean' || x === null)
      out[field] = x;
    if (typeof x === 'string' && /^[\w.-]{1,100}$/u.test(x))
      out[field] = fullEvidenceText(x, 'text').text;
  }
  return out;
}

export function publicTask(
  input: JsonObject,
  size: number | undefined,
): JsonObject {
  const result = scalars(input, 'benchmarkStep issue truncated');
  if (typeof input.prompt !== 'string') return result;
  const safe = fullEvidenceText(input.prompt, 'text');
  // Preserve trailing instructions (for example required checks and format).
  // Redact before splitting so an excerpt boundary cannot expose a credential.
  result.prompt = safe.text;
  if (size !== undefined && safe.text.length > size) {
    const chars = Array.from(safe.text);
    const head = Math.floor((size - 3) / 2);
    result.prompt =
      chars.length <= size || size <= 3
        ? chars.slice(0, size).join('')
        : chars.slice(0, head).join('') +
          '\n…\n' +
          chars.slice(head + 3 - size).join('');
  }
  if (safe.text !== result.prompt || safe.truncated) result.truncated = true;
  if (safe.redacted || input.redacted) result.redacted = true;
  return result;
}

export function performance(value: JsonObject, focus?: string): JsonObject {
  const data = row(value.data);
  const out = scalars(value, 'status');
  if (focus === undefined || focus === 'usage')
    Object.assign(
      out,
      scalars(value, 'inputTokens outputTokens totalTokens costUsd'),
    );
  if (typeof data.count !== 'number') return out;
  delete out.status;
  const layers = rows(data.sources);
  out.requests = data.count;
  if (layers.reduce((n, v) => n + Number(v.count), 0) === data.count) {
    if (layers.every((v) => typeof v.errors === 'number'))
      out.requestErrors = layers.reduce((n, v) => n + Number(v.errors), 0);
    if (layers.every((v) => typeof v.retries === 'number'))
      out.retries = layers.reduce((n, v) => n + Number(v.retries), 0);
  }
  if (!focus || focus === 'latency' || data.dropped || data.reduced)
    Object.assign(out, scalars(data, 'dropped reduced'));
  if (!focus || focus === 'latency') {
    const metrics = focus
      ? ['ttftMs']
      : [
          'ttftMs',
          'firstTextMs',
          'firstToolMs',
          'firstReasoningMs',
          'maxGapMs',
          'durationMs',
        ];
    out.layers = layers.map((v) => {
      const layer = scalars(
        v,
        'layer count errors retries truncated truncationObserved',
      );
      for (const name of metrics)
        layer[name] = scalars(row(v[name]), 'observed p50 p95');
      return layer;
    });
  }
  return out;
}

export function requestRow(v: JsonObject): JsonObject {
  return {
    ...scalars(
      v,
      'status ttftMs firstTextMs firstReasoningMs firstToolMs durationMs maxGapMs truncated',
    ),
    layer: v.source === 'pi' ? 'sdk' : v.source === 'relay' ? 'http' : null,
    retry: !!v.retryOf,
    usage: scalars(
      v,
      'inputTokens outputTokens totalTokens cachedTokens cacheWriteTokens reasoningTokens',
    ),
  };
}

export function resourceRow(v: JsonObject): JsonObject {
  return {
    ...scalars(v, 'type name scope instance errors lowerBound'),
    coverage: scalars(row(v.coverage), 'discovered read loaded invoked'),
    ...(!v.version
      ? {}
      : { version: scalars(row(v.version), 'granularity digest') }),
    facts: scalars(row(v.facts), 'configured discovered read loaded invoked'),
  };
}
export function verificationRow(v: JsonObject): JsonObject {
  const checks = rows(v.checks),
    components = rows(v.components);
  const result = scalars(
    v,
    'benchmarkStep passed score coverage threshold rule strategy total passedCount',
  );
  if (checks.length) {
    result.checks = checks
      .filter((c) => c.status !== 'passed')
      .slice(0, 5)
      .map((c) => scalars(c, 'id status group reasonCode'));
    result.omitted = checks.length - result.checks.length;
  }
  if (components.length) {
    result.components = components
      .slice(0, 5)
      .map((c) => scalars(c, 'name value primary'));
    if (components.length > 5) result.componentsTruncated = true;
  }
  return result;
}
export function stepRow(v: JsonObject): JsonObject {
  const calls = rows(v.calls);
  return {
    ...scalars(v, 'stepId source benchmarkStep'),
    calls: calls
      .slice(0, 6)
      .map((call) => scalars(call, 'name status durationMs')),
    ...(calls.length > 6 ? { truncated: true } : {}),
  };
}

// The SDK's overall delivery status can also reflect verifier files. Use only
// the visible listing, never the unfiltered count or private file metadata.
export function listedDeliverables(data: JsonObject): JsonObject[] | undefined {
  if (!Array.isArray(data.items)) return;
  return rows(data.items).filter(
    (v) =>
      v.stage === 'solve' || (v.kind === 'model-patch' && v.stage === null),
  );
}

function executionFacts(data: JsonObject): JsonObject {
  const facts: JsonObject = {};
  for (const key of ['firstModification', 'lastTest']) {
    if (data[key]) facts[key] = scalars(row(data[key]), 'stepId name status');
  }
  if (data.testAfterModification === 'yes') facts.testAfterModification = 'yes';
  const hints = rows(data.shellTestHints);
  if (hints.length) {
    facts.shellTestHints = hints.slice(0, 3).map((v) => scalars(v, 'stepId'));
    if (hints.length > 3) facts.omittedHints = hints.length - 3;
  }
  return facts;
}

export function behavior(value: JsonObject, compact = false): JsonObject {
  const data = row(value.data);
  const tools = rows(data.tools);
  const issues = rows(data.calls).filter(
    (v) => v.status !== 'succeeded' || v.repeated,
  );
  const toolLimit = compact ? 3 : 6;
  const issueLimit = compact ? 1 : 6;
  const result: JsonObject = {
    ...scalars(value, 'status'),
    ...scalars(data, 'complete unmatchedResults'),
    ...executionFacts(data),
    ...(tools.length > toolLimit || issues.length > issueLimit
      ? { truncated: true }
      : {}),
  };
  if (Array.isArray(data.tools))
    result.tools = tools
      .slice(0, toolLimit)
      .map((v) =>
        scalars(v, 'name calls failures missing repeated recovered unknown'),
      );
  const problems = issues
    .slice(0, issueLimit)
    .map((v) => scalars(v, 'stepId name status repeated'));
  if (compact) {
    if (problems.length) result.issue = problems[0];
  } else {
    if (Array.isArray(data.calls)) result.issues = problems;
    Object.assign(result, scalars(data, 'parallelSteps'));
    if (data.sessions)
      result.sessions = scalars(
        row(data.sessions),
        'sessions unresolved coverage attributedChildTokens unattributedTokens inconsistent',
      );
  }
  return result;
}
