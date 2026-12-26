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

import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const evaluatorTracerUrl = 'http://127.0.0.1:8787';

export async function startEvaluatorTracer(
  dataDirectory: string,
): Promise<void> {
  // The published Evaluator CLI lives beside its SDK entry point.
  const cli = fileURLToPath(
    new URL('./cli.js', import.meta.resolve('arsi-evaluator')),
  );
  const directory = join(dataDirectory, 'tracer');
  await promisify(execFile)(process.execPath, [
    cli,
    'tracer',
    'serve',
    '--url',
    evaluatorTracerUrl,
    '--db',
    join(directory, 'trace.db'),
    '--spool',
    join(directory, 'spool'),
  ]);
}
