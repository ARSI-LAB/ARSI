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

import { getLogger } from '@logtape/logtape';
import { lstat, realpath } from 'node:fs/promises';
import { join, relative, sep, resolve, isAbsolute } from 'node:path';
import type {
  JsonObject,
  JsonSchema,
  RuntimeContext,
} from '../../../contracts/index.js';
import { typedArtifact } from '../../../contracts/models/measurement.js';
import { object, string, digest } from '../../../shared/json.js';
import { validate } from '../../../shared/schema.js';
import {
  evidenceIssue,
  evidenceSdk,
  type EvidenceApi,
} from './evidence-sdk.js';

const text = { type: 'string', minLength: 1 };
const number = { type: ['number', 'null'], minimum: 0 };
const properties = {
  id: text,
  attemptId: { type: ['string', 'null'] },
  outcome: {
    enum: ['passed', 'failed', 'pending', 'unavailable', 'score_only'],
  },
  score: { type: ['number', 'null'] },
  solveMs: number,
  totalTokens: number,
  complete: { type: ['boolean', 'null'] },
  timeout: { type: 'boolean' },
};
const header = {
  runId: text,
  relativeRoot: { type: 'string' },
  snapshot: text,
  candidateRef: text,
  items: {
    type: 'array',
    items: {
      type: 'object',
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  },
};
const schema: JsonSchema = {
  type: 'object',
  properties: header,
  required: Object.keys(header),
  additionalProperties: false,
};
export const harnessIndexId = 'measurement.harness-evidence/v1';

export type HarnessItem = {
  id: string;
  attemptId: string | null;
  outcome: string;
  score: number | null;
  solveMs: number | null;
  totalTokens: number | null;
  complete: boolean | null;
  timeout: boolean;
};
export type HarnessIndex = {
  runId: string;
  relativeRoot: string;
  snapshot: string;
  candidateRef: string;
  items: HarnessItem[];
};

export function parseHarnessIndex(
  value: unknown,
  extension: JsonObject,
): HarnessIndex {
  if (
    extension.schemaId !== harnessIndexId ||
    extension.schemaDigest !== digest(schema)
  )
    throw new Error('Unexpected Harness evidence schema');
  validate(schema, value, 'Harness evidence index');
  return value as HarnessIndex;
}

export async function evidenceRoot(call: string, sub: string): Promise<string> {
  const parts = sub === '' ? [] : sub.split('/');
  if (
    isAbsolute(sub) ||
    parts.some((p) => !p || p === '.' || p === '..' || /[\\:]/u.test(p))
  )
    throw new Error('Invalid SDK location');
  let current = call;
  const root = await realpath(call);
  if (
    (await lstat(call)).isSymbolicLink() ||
    relative(resolve(call), root) !== ''
  )
    throw new Error('Invalid SDK call root');
  for (const part of ['sdk', ...parts]) {
    current = join(current, part);
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Invalid SDK directory');
  }
  if ((await realpath(current)) !== join(root, 'sdk', ...parts))
    throw new Error('Unexpected SDK location');
  return current;
}
const optionalRecord = (v: unknown): JsonObject =>
  v === null || v === undefined ? {} : object(v);
function item(id: string, record?: JsonObject): HarnessItem {
  const assessment = optionalRecord(record?.assessment),
    solve = optionalRecord(record?.solve);
  const valid = assessment.status === 'valid';
  const score =
    valid && typeof assessment.score === 'number' ? assessment.score : null;
  const ms = optionalRecord(record?.stageDurationMs).solve;
  const tokens = optionalRecord(solve.usage).totalTokens;
  const complete = optionalRecord(record?.accounting).complete;
  return {
    id,
    attemptId: record ? string(object(record.key).attemptId) : null,
    outcome: !record
      ? 'pending'
      : !valid
        ? 'unavailable'
        : assessment.passed === true
          ? 'passed'
          : assessment.passed === false
            ? 'failed'
            : score !== null
              ? 'score_only'
              : 'unavailable',
    score,
    solveMs: typeof ms === 'number' ? Math.round(ms) : null,
    totalTokens: typeof tokens === 'number' ? tokens : null,
    complete: typeof complete === 'boolean' ? complete : null,
    timeout:
      Array.isArray(record?.errors) &&
      record.errors.some(
        (e) =>
          object(e).code === 'SOLVER_AGENT_TIMEOUT' &&
          object(e).stage === 'solve',
      ),
  };
}

// The SDK fingerprints the manifest, allocations and selected files without
// parsing trajectories. A changed/moved tree cannot silently supply new facts.
export async function indexHarnessEvidence(
  context: RuntimeContext,
  result: JsonObject,
  run: JsonObject,
  candidateRef: string,
  ids: string[],
  records: JsonObject[],
  sdk: EvidenceApi | undefined = evidenceSdk(),
): Promise<JsonObject[]> {
  if (
    !sdk ||
    !Array.isArray(run.units) ||
    !ids.length ||
    typeof result.runDirectory !== 'string' ||
    !context.directory
  )
    return [];
  try {
    const sub = relative(
      join(context.directory, 'sdk'),
      resolve(result.runDirectory),
    )
      .split(sep)
      .join('/');
    const directory = await evidenceRoot(context.directory, sub);
    const view = await sdk.openHarnessEvidence({
      directory,
      unitIds: ids,
      fields: [],
      signal: context.signal,
    });
    if (view.runId !== run.runId) throw new Error('SDK run mismatch');
    const byId = new Map(records.map((r) => [string(object(r.key).taskId), r]));
    const index: HarnessIndex = {
      runId: view.runId,
      snapshot: view.snapshot,
      relativeRoot: sub,
      candidateRef,
      items: ids.map((id) => item(id, byId.get(id))),
    };
    validate(schema, index, 'Harness evidence index');
    context.signal.throwIfAborted();
    return [
      typedArtifact(
        harnessIndexId,
        schema,
        await context.artifacts.putJson(index),
      ),
    ];
  } catch (error) {
    const issue = evidenceIssue(error, context.signal);
    getLogger(['arsi', 'plugin', 'evaluator']).warn(
      'Optional Harness evidence unavailable ({issue})',
      { issue },
    );
    return [];
  }
}
