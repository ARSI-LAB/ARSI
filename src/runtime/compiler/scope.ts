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

import type { JsonValue } from '../../contracts/index.js';
import {
  compileExpression,
  expressionPaths,
  expressions,
} from '../policy/expression.js';
export { safeIdentifier } from '../policy/steps.js';
export const scopeRoots = ['application', 'config', 'input', 'state', 'steps'];
export interface Scope {
  readonly names: readonly string[];
  readonly frames: readonly {
    declared: ReadonlySet<string>;
    completed: ReadonlySet<string>;
  }[];
  readonly parallel: boolean;
  readonly loopDepth: number;
}

export function isStepResultPath(path: readonly string[]): boolean {
  const field = path[2];
  return (
    field === 'output' ||
    (path.length === 3 && (field === 'status' || field === 'reason'))
  );
}

export function validateTemplate(
  value: JsonValue,
  scope: Scope,
  label: string,
  additional: readonly string[] = [],
): void {
  const roots = [...scope.names, ...additional];
  for (const expression of expressions(value)) {
    const ast = compileExpression(expression, roots);
    for (const path of expressionPaths(ast)) {
      if (!roots.includes(path[0]!))
        throw new Error(`${label}: root ${path[0]} is not allowed`);
      if (path[0] === 'steps') {
        if (!isStepResultPath(path))
          throw new Error(
            `${label}: step reference must use steps.<id>.output, .status or .reason`,
          );
        const name = path[1]!;
        const frame = [...scope.frames]
          .reverse()
          .find((entry) => entry.declared.has(name));
        if (!frame?.completed.has(name))
          throw new Error(`${label}: unavailable output steps.${name}`);
      }
    }
  }
}
