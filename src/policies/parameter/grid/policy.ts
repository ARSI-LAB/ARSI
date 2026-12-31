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

import { jsonArray, definePolicy } from 'arsi/policy';
import {
  searchDefaults,
  searchResultSchema,
  baseline,
  result,
  trial,
} from '../search.js';

export default definePolicy({
  id: 'policy.parameter-grid',
  description:
    'Search a parameter grid and select candidates by measured metrics.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { candidateRef: { type: 'string', minLength: 1 } },
  },
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      maxCandidates: {
        type: 'integer',
        minimum: 1,
        maximum: 100000,
        default: 1000,
      },
    },
  },
  outputSchema: searchResultSchema(['search-exhausted', 'max-candidates']),
  require: {
    proposer: 'contract.proposer-grid',
    evaluator: 'contract.inferencebench',
    selector: 'contract.selector-metrics',
  },
  defaults: searchDefaults('proposer.grid'),
  async run(ctx) {
    const { state } = ctx;
    const parent = await baseline(ctx);
    const limit = Number(ctx.config.maxCandidates);
    const history = jsonArray(state.history);
    while (!state.exhausted && history.length < limit) {
      await ctx.session.run('trial', async () => {
        const proposal = await ctx.invoke(
          'proposer',
          {
            parent,
            cursor: state.cursor ?? 0,
          },
          { step: 'propose' },
        );
        if (proposal.status !== 'candidate') {
          state.exhausted = true;
          return;
        }
        await trial(ctx, parent, proposal.candidateRef, proposal.parameters);
        state.cursor = proposal.nextCursor;
        state.exhausted =
          Number(proposal.nextCursor) >= Number(proposal.totalCandidates);
        ctx.reportProgress({
          name: 'trials',
          current: history.length,
          total: limit,
        });
      });
    }
    return result(
      ctx,
      parent,
      state.exhausted ? 'search-exhausted' : 'max-candidates',
    );
  },
});
