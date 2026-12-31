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

import {
  boardContract,
  type BoardEntry,
  type BoardInput,
  type BoardOutput,
  type Operation,
} from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import { parseConfig } from '../../shared/schema.js';

/** A successful post receipt is the message. Replaying a call cannot append a second copy. */
export async function createBoard(): Promise<
  Operation<BoardInput, BoardOutput>
> {
  return {
    async execute(input, ctx) {
      if (input.op === 'post') return { id: ctx.callId };
      const entries: BoardEntry[] = [];
      const calls =
        ctx.facts.scan?.('calls') ?? (await ctx.facts.list('calls'));
      for await (const row of calls) {
        ctx.signal.throwIfAborted();
        if (
          row.experimentId !== ctx.experimentId ||
          row.bindingId !== ctx.bindingId ||
          row.contractId !== boardContract.id ||
          row.status !== 'succeeded'
        )
          continue;
        const post = parseConfig<BoardInput>(
          boardContract.input_schema,
          row.input,
          'Board receipt',
        );
        if (post.op !== 'post' || post.view !== input.view) continue;
        entries.push({
          id: string(row.callId),
          createdAt: string(row.finishedAt),
          author: post.author,
          content: post.content,
          ...(post.attempt !== undefined && { attempt: post.attempt }),
          ...(post.teamRevision && { teamRevision: post.teamRevision }),
        });
      }
      entries.sort(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      );
      return { entries: entries.slice(-(input.limit ?? 10)) };
    },
    async dispose() {},
  };
}
