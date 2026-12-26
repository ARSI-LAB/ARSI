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

import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '../../contracts/index.js';
import { recordSchema } from '../../contracts/models/measurement.js';
import { digest, object } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';

const text: JsonObject = { type: 'string', minLength: 1 };
const shape = {
  type: 'array',
  items: { type: 'integer', minimum: 1 },
};
const floatDtypes = ['float16', 'bfloat16', 'float32'];
const inputDtype = { enum: [...floatDtypes, 'int32', 'int64'] };
const tensorSchema = recordSchema(
  { shape, dtype: inputDtype, contiguous: { type: 'boolean', default: true } },
  ['shape', 'dtype'],
);
const outputTensor = recordSchema({
  shape,
  dtype: { enum: [...floatDtypes, 'int8'] },
  contiguous: { type: 'boolean' },
  independent: { type: 'boolean' },
});
export type OperatorCase = {
  id: string;
  seed: number;
  group?: string;
  contract?: JsonObject;
  benchmarkUs?: number;
  validationOnly?: boolean;
};

const contractSchema = recordSchema(
  {
    inputs: { type: 'array', minItems: 1, items: tensorSchema },
    output: {
      oneOf: [
        outputTensor,
        { type: 'array', minItems: 1, items: outputTensor },
      ],
    },
    inputUnmodified: { type: 'boolean' },
    nonFinite: { const: 'match-reference' },
  },
  ['inputs', 'output', 'inputUnmodified'],
);
const requiredTask = {
  schemaVersion: { const: 'rsi.kernel-task/v1' },
  id: text,
  cases: {
    type: 'array',
    minItems: 1,
    items: recordSchema(
      {
        id: text,
        seed: { type: 'integer', minimum: 0 },
        group: text,
        contract: contractSchema,
        benchmarkUs: { type: 'number', exclusiveMinimum: 0 },
        validationOnly: { type: 'boolean' },
      },
      ['id', 'seed'],
    ),
  },
  contract: contractSchema,
};
const taskSchema = recordSchema(
  { ...requiredTask, replay: { const: 'replay.py' } },
  Object.keys(requiredTask),
);

const sha = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
async function readTaskFile(directory: string, name: string): Promise<Buffer> {
  const path = join(directory, name);
  if (!(await lstat(path)).isFile())
    throw new Error(`Operator task ${name} must be an ordinary file`);
  return readFile(path);
}

export function requireOperatorReplay(
  replay: Uint8Array | undefined,
): Uint8Array {
  if (!replay)
    throw new Error('Full-call evaluation requires task.replay: replay.py');
  return replay;
}

export async function loadOperatorTask(
  directory: string,
  requireReplay = false,
): Promise<{
  definition: JsonObject;
  reference: Buffer;
  replay?: Buffer;
  taskDigest: string;
  cases: OperatorCase[];
}> {
  const definition = object(
    JSON.parse((await readTaskFile(directory, 'task.json')).toString('utf8')),
  );
  validate(taskSchema, definition, 'operator task');
  const cases = definition.cases as OperatorCase[];
  if (new Set(cases.map((c) => c.id)).size !== cases.length)
    throw new Error('Operator task case IDs must be unique');
  const reference = await readTaskFile(directory, 'problem.py');
  const replay =
    definition.replay === undefined
      ? undefined
      : await readTaskFile(directory, 'replay.py');
  if (requireReplay) requireOperatorReplay(replay);
  const files = {
    ...(replay && { 'replay.py': sha(replay) }),
    'problem.py': sha(reference),
    'test.py': sha(await readTaskFile(directory, 'test.py')),
  };
  return {
    definition,
    cases,
    reference,
    ...(replay && { replay }),
    taskDigest: digest({ definition, files }),
  };
}

export function selectOperatorCases(
  cases: OperatorCase[],
  ids: string[],
): OperatorCase[] {
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new Error('caseIds must be nonempty and unique');
  const selected = ids.map((id) => {
    const item = cases.find((c) => c.id === id);
    if (!item) throw new Error(`Unknown SDK operator case ${id}`);
    return item;
  });
  const scoring = selected.filter((c) => !c.validationOnly);
  if (!scoring.length)
    throw new Error('At least one case must have validationOnly disabled');
  const references = scoring.filter((c) => c.benchmarkUs !== undefined);
  if (references.length && references.length !== scoring.length)
    throw new Error('Set benchmarkUs on all scoring cases or none');
  return selected;
}
