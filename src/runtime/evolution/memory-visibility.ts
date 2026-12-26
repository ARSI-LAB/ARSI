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
  JsonObject,
  JsonValue,
  RuntimeContext,
  RuntimeEvolutionEvidenceView,
} from '../../contracts/index.js';
import {
  payloadSecrets,
  redactText,
  secretField,
  secretValues,
} from '../../shared/secrets.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { redactToolFilePaths } from '../services/agent-execution/tool-files.js';
import { containsFeedback } from '../storage/experience-library.js';
import { asObject } from './evidence-window.js';
import { observesMemoryCall } from './memory-history.js';
import type { MemoryConfig } from './schema.js';

const privateField =
  /^(?:thinking.*|reasoning(?:content|text|summary)?|chainofthought|analysis|private.*|groundtruth.*|referenceanswers?|expected(?:answers?|outputs?)?|answers?|answerkey|gold(?:en)?answers?|hidden.*|judgeanswers?|correctanswers?|systemprompt|cwd|homedirectory|datadirectory|rootdirectory|env|environmentvariables|base64|host(?:name)?|endpoint|baseurl|headers|auth|cookies?)$/i;
const hiddenReasoning =
  /<think(?:ing)?(?:\s[^>]*)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi;
function cleanText(text: string, secrets: string[]): string {
  return redactToolFilePaths(redactText(text, secrets))
    .replace(hiddenReasoning, '[omitted]')
    .replace(/(?:https?|ssh):\/\/[^/\s@]+@/gi, '[redacted]@')
    .replace(
      /(?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|(?<![\w:./])\/(?!\/|dev\/null\b)(?:[\w.-]+\/)+)[^\s"'\x60<>]*/gu,
      '[local path]',
    )
    .replace(
      /\b(?:bearer\s+[\w.+/=-]+|(?:api[-_]?key|password|token|secret|authorization)\s*["']?\s*[:=]\s*["']?[^"'\s,}]+)/gi,
      '[redacted]',
    )
    .replace(
      /(?:^|[\n\r])(?=[^\n\r]*(?:ground[_ -]?truth|reference[_ -]?answer|expected[_ -]?(?:answer|output)|(?:judge|correct)[_ -]?answer|private[_ -]?key|answer[_ -]?key|hidden[_ -]?answer)["']?\s*[:=])[^\r\n]*/gi,
      '\n[private content omitted]',
    );
}
function isPrivate(value: JsonObject): boolean {
  return (
    value.access === 'private' ||
    value.visibility === 'private' ||
    value.private === true ||
    value.role === 'system' ||
    value.type === 'thinking' ||
    value.type === 'reasoning'
  );
}
function scrubText(value: string, secrets: string[], indent?: number): string {
  if (/^\s*[\[{]/.test(value)) {
    try {
      const parsed: JsonValue = JSON.parse(value);
      return JSON.stringify(
        scrub(parsed, payloadSecrets(parsed, secrets)),
        null,
        indent,
      );
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  if (value.includes('\n') && /^[ \t]*[\[{]/m.test(value)) {
    // Parse intact JSONL records before cleaning individual strings. Redacting
    // the serialized line first can corrupt escaping and hide private fields.
    return value
      .replace(hiddenReasoning, '[omitted]')
      .split('\n')
      .map((line) =>
        /^\s*[\[{]/.test(line)
          ? scrubText(line, secrets)
          : cleanText(line, secrets),
      )
      .join('\n');
  }
  return cleanText(value, secrets);
}

/** Recheck imported evidence against current secrets without rewriting the library. */
export function materialText(value: string): string {
  return scrubText(value, secretValues(), value.includes('\n') ? 2 : undefined);
}

function scrub(value: JsonValue, secrets: string[]): JsonValue {
  if (typeof value === 'string') return scrubText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => scrub(v, secrets));
  if (!value || typeof value !== 'object') return value;
  if (isPrivate(value)) return '[private content omitted]';
  const result: JsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      privateField.test(key.replace(/[-_\s]/g, '')) ||
      (secretField.test(key) && typeof entry !== 'number') ||
      ['__proto__', 'constructor', 'prototype'].includes(key)
    )
      continue;
    result[cleanText(key, secrets)] = scrub(entry, secrets);
  }
  return result;
}

/** All text is sanitized before the material gets its immutable content ID. */
export function memoryProjection(
  value: JsonValue,
  view: RuntimeEvolutionEvidenceView,
): JsonValue {
  const safe = scrub(value, payloadSecrets(value, secretValues()));
  if (view === 'execution' && containsFeedback(JSON.stringify(safe)))
    return '[training feedback restricted]';
  return safe;
}

// Raw native profiles may also contain task inputs, responses and scores.
// Keep the path of each observed field so a requested model or version range
// cannot be confused with a reported service identity.
const measured =
  /^(?:software|modelIdentity|device(?:s|Type|Name)?|hardware|resourcesVerified|verified|workload|concurrency|accelerator|processor|engine|harness|evaluator|framework|benchmark|package(?:Id|Name)?|codeId|commit|revision|(?:engine|model|harness|evaluator|package|sdk|runtime|driver|framework|compiler|toolchain)?Version)$/i;
function observed(value: JsonValue): JsonValue | undefined {
  if (Array.isArray(value)) {
    const items = value.map(observed).filter((v) => v !== undefined);
    return items.length ? items : undefined;
  }
  if (!value || typeof value !== 'object' || isPrivate(value)) return;
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (
      ['__proto__', 'constructor', 'prototype'].includes(key) ||
      privateField.test(key.replace(/[-_\s]/g, ''))
    )
      continue;
    if (
      measured.test(key) &&
      (item === null ||
        typeof item !== 'object' ||
        (Array.isArray(item) &&
          item.every((v) => typeof v === 'string' || typeof v === 'number')))
    ) {
      result[key] = item;
    } else if (
      key === 'workload' &&
      item &&
      typeof item === 'object' &&
      !Array.isArray(item)
    ) {
      result[key] = Object.fromEntries(
        Object.entries(item).filter(
          ([k, v]) =>
            /^(type|inputTokens|outputTokens|requests|durationSeconds|requestRate|warmups|testType|batchSize|concurrency|sequenceLength)$/i.test(
              k,
            ) && typeof v !== 'object',
        ),
      );
    } else {
      const nested = observed(item);
      if (nested !== undefined) result[key] = nested;
    }
  }
  if (Object.keys(result).length) return result;
}

export async function measuredEnvironment(
  context: RuntimeContext,
  m: JsonObject,
): Promise<JsonObject> {
  const result: JsonObject = {};
  const summary = Array.isArray(m.extensions)
    ? m.extensions.find(
        (item) =>
          asObject(item).schemaId === 'measurement.environment-summary/v1',
      )
    : undefined;
  for (const [key, raw] of Object.entries({
    conditions: m.conditions,
    provenance: m.provenance,
    profile: m.profile,
    environment: summary,
  })) {
    const pointer = asObject(raw);
    if (
      typeof pointer.artifactRef !== 'string' ||
      /private/i.test(String(pointer.schemaId))
    )
      continue;
    context.signal.throwIfAborted();
    const value = observed(
      await context.artifacts.readJson(pointer.artifactRef),
    );
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function linkedMeasurements(value: JsonValue, refs: Set<string>): void {
  if (Array.isArray(value))
    for (const item of value) linkedMeasurements(item, refs);
  else if (value && typeof value === 'object' && !isPrivate(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (/(?:measurement|^evidence)Refs?$/i.test(key)) {
        for (const ref of Array.isArray(item) ? item : [item])
          if (typeof ref === 'string' && /^measurement-[\w-]+$/.test(ref))
            refs.add(ref);
      } else if (!privateField.test(key.replace(/[-_\s]/g, '')))
        linkedMeasurements(item, refs);
    }
  }
}

/** Follow only references in this admitted caller's input, within its own experiment and observation scope. */
export async function recommendationContext(
  context: RuntimeContext,
  config: MemoryConfig,
): Promise<JsonValue> {
  const record = await context.facts.read('calls', context.callId);
  const input = record.input ?? null;
  const current: JsonObject = {
    path: record.path ?? null,
    input: memoryProjection(input, config.evidenceView),
  };
  if (config.evidenceView === 'training-summary') return current;
  const refs = new Set<string>();
  linkedMeasurements(input, refs);
  const measured: JsonObject[] = [];
  for (const ref of refs) {
    context.signal.throwIfAborted();
    const item = await optionalFact(context.facts, 'measurements', ref);
    if (
      !item ||
      item.experimentId !== context.experimentId ||
      typeof item.callId !== 'string'
    )
      continue;
    const source = await optionalFact(context.facts, 'calls', item.callId);
    if (!source || !observesMemoryCall(config, source)) continue;
    const known = await measuredEnvironment(
      context,
      await context.readMeasurement(ref),
    );
    if (Object.keys(known).length)
      measured.push({ measurementRef: ref, ...known });
  }
  if (measured.length)
    current.measured = memoryProjection(measured, config.evidenceView);
  return current;
}
