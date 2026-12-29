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
  OperationDefinition,
} from '../../contracts/index.js';
import type {
  GridProposerInput,
  GridProposerOutput,
} from '../../contracts/plugin-types/proposer-grid.js';
import { commitParameters } from '../shared/parameter-editing/index.js';
import { safePath } from '../shared/file-application/target.js';
import type { GridProposerConfig } from './schema.js';
import { gridDoctorRules } from './doctor.js';

type Axis = { name: string; size: number; values: JsonValue[] };

function axes(space: GridProposerConfig['searchSpace']): {
  values: Axis[];
  total: number;
} {
  let total = 1;
  const names = new Set<string>();
  const values = space.map((entry): Axis => {
    const { name } = entry;
    if (
      names.has(name) ||
      ['__proto__', 'constructor', 'prototype'].includes(name)
    )
      throw new Error(
        `searchSpace.${name}: duplicate or forbidden parameter name`,
      );
    names.add(name);
    total *= entry.values.length;
    if (!Number.isSafeInteger(total))
      throw new Error('searchSpace cardinality exceeds the safe integer range');
    return {
      name,
      values: structuredClone(entry.values),
      size: entry.values.length,
    };
  });
  return { values, total };
}

type GridPoint =
  | Omit<Extract<GridProposerOutput, { status: 'candidate' }>, 'candidateRef'>
  | Extract<GridProposerOutput, { status: 'exhausted' }>;

/** Compute the configured point without committing a candidate during a Policy check. */
export function prepareGrid(config: GridProposerConfig): {
  path: string;
  point(cursor: number): GridPoint;
} {
  const path = safePath(config.path);
  if (path.includes(':'))
    throw new Error('path must not contain a drive or alternate data stream');
  const grid = axes(config.searchSpace);
  return {
    path,
    point(cursor) {
      if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > grid.total)
        throw new Error(
          `cursor must be an integer between 0 and ${grid.total}`,
        );
      if (cursor === grid.total)
        return {
          status: 'exhausted',
          nextCursor: cursor,
          totalCandidates: grid.total,
        };
      let remaining = cursor;
      const parameters: JsonObject = {};
      for (const axis of [...grid.values].reverse()) {
        const index = remaining % axis.size;
        remaining = Math.floor(remaining / axis.size);
        parameters[axis.name] = structuredClone(axis.values[index]!);
      }
      return {
        status: 'candidate',
        parameters,
        nextCursor: cursor + 1,
        totalCandidates: grid.total,
      };
    },
  };
}

export const createGridProposer: OperationDefinition<
  GridProposerInput,
  GridProposerOutput,
  GridProposerConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', gridDoctorRules);
  const grid = prepareGrid(config);
  return {
    async execute(input, context): Promise<GridProposerOutput> {
      context.signal.throwIfAborted();
      const point = grid.point(input.cursor);
      if (point.status === 'exhausted') return point;
      return {
        ...point,
        candidateRef: await commitParameters(
          input.parent,
          grid.path,
          point.parameters,
          context,
        ),
      };
    },
    async dispose(): Promise<void> {},
  };
};
