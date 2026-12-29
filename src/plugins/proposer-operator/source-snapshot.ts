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

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type Candidate,
  type JsonObject,
  type RuntimeContext,
} from '../../contracts/index.js';
import { type OperatorProposerConfig } from './schema.js';
import {
  readOperatorSource,
  readCaseMetrics,
} from '../shared/operator-attempt/service.js';
import {
  operatorTaskDir,
  sourceSnapshot,
  type OperatorStageInput,
} from '../shared/operator-attempt/agent.js';

export async function operatorSnapshot(
  parent: Candidate,
  config: OperatorProposerConfig,
  assessment: JsonObject,
  context: RuntimeContext,
): Promise<
  Pick<
    OperatorStageInput,
    'sourcePath' | 'sourceFiles' | 'editablePaths' | 'files'
  >
> {
  const source = await readOperatorSource(parent, assessment, context);
  const files: Record<string, string> = {};
  for (const [path, content] of Object.entries(source.files))
    files[sourceSnapshot + path] = content;
  for (const name of ['problem.py', 'test.py', 'task.json'])
    files[operatorTaskDir + name] = await readFile(
      join(config.task.directory, name),
      'utf8',
    );
  const cases = await readCaseMetrics(assessment, context);
  if (cases)
    files[operatorTaskDir + 'case-metrics.json'] = JSON.stringify(
      cases,
      null,
      2,
    );
  return {
    sourcePath: source.sourcePath,
    sourceFiles: Object.keys(source.files),
    editablePaths: source.editablePaths,
    files,
  };
}
