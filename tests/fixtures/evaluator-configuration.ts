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

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  RuntimeContext,
  type JsonObject,
  type Operation,
} from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';

/** Read the real plugin's SDK input, stopping at the evaluation budget boundary. */
export async function captureEvaluatorConfiguration<
  I extends JsonObject,
  O extends JsonObject,
>(
  operation: Operation<I, O>,
  input: I,
  execution: JsonObject,
  directory: string,
): Promise<JsonObject> {
  const stopped = new Error('Stop before evaluation');
  let released = false;
  const context = new RuntimeContext().extend({
    directory,
    signal: new AbortController().signal,
    charge: async () => {
      throw stopped;
    },
    withInstance: async (_candidate, _capability, use) => {
      try {
        return await use(execution);
      } finally {
        released = true;
      }
    },
  });
  try {
    await assert.rejects(
      () => operation.execute(input, context),
      (error) => {
        if (error !== stopped) throw error;
        return true;
      },
    );
    assert.equal(released, true);
    return object(
      JSON.parse(await readFile(join(directory, 'evaluator.json'), 'utf8')),
    );
  } finally {
    await operation.dispose();
  }
}
