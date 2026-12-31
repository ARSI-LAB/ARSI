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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  callLabels,
  ownerCallId,
} from '../../src/shared/observation/call-labels.js';
import type { CallSummary } from '../../src/contracts/observation.js';
const call = (
  callId: string,
  pluginId: string,
  parentCallId: string | null,
  path: string,
): CallSummary => ({
  callId,
  pluginId,
  contractId: pluginId === 'agent.pi' ? 'contract.agent' : null,
  parentCallId,
  path,
  bindingId: pluginId.split('.')[0]!,
  status: 'succeeded',
  startedAt: null,
  finishedAt: null,
  error: null,
});
test('agent calls retain business ownership through nested agents without confusing missing or cyclic parents', () => {
  for (const component of ['memory', 'proposer', 'reflection']) {
    const parent = call(
      'parent',
      `${component}.agent`,
      'root',
      'loop/0/remember',
    );
    parent.sessionId = 'session-1';
    const agent = call('agent', 'agent.pi', 'parent', 'call-parent');
    const nested = call('nested', 'agent.pi', 'agent', 'call-agent');
    const labels = callLabels(nested, [parent, agent, nested]);
    assert.equal(
      labels.title,
      `${component[0]!.toUpperCase()}${component.slice(1)}`,
    );
    assert.equal(labels.session, 'Session 1');
    assert.equal(labels.plugins, `${component}.agent → agent.pi`);
    assert.equal(labels.path, 'loop/0/remember');
    assert.equal(ownerCallId(nested, [parent, agent, nested]), 'parent');
  }
  const orphan = call('orphan', 'agent.pi', 'missing', 'call-missing');
  assert.equal(callLabels(orphan, [orphan]).title, 'Agent');
  assert.equal(callLabels(orphan, [orphan]).path, null);
  assert.equal(ownerCallId(orphan, [orphan]), 'orphan');
  const cycle = call('cycle', 'agent.pi', 'cycle', 'call-cycle');
  assert.equal(callLabels(cycle, [cycle]).title, 'Agent');
  assert.equal(ownerCallId(cycle, [cycle]), 'cycle');
});

test('call labels use bindings and verified evaluation stages, without inventing Sessions from a historical Reflection trigger', () => {
  const proposer = {
    ...call('p', 'proposer.agent', 'root', 'loop/1/renamed'),
    bindingId: 'invariantProposer',
  };
  assert.equal(callLabels(proposer, [proposer]).title, 'Inv Proposer');
  assert.equal(
    callLabels({ ...proposer, bindingId: 'composer' }, []).title,
    'Composer',
  );
  assert.equal(
    callLabels({ ...proposer, bindingId: 'custom' }, []).title,
    'custom',
  );
  const evaluator = call(
    'e',
    'evaluator.agentbench',
    'root',
    'loop/1/arbitrary',
  );
  assert.equal(
    callLabels(
      evaluator,
      [],
      new Map([['e', { session: 'Session 2', variant: 'Invariant' }]]),
    ).title,
    'Evaluator · Inv',
  );
  assert.equal(callLabels(evaluator, []).title, 'Evaluator');
  const reflection = {
    ...call('r', 'reflection.agent', 'root', 'reflection/id'),
    triggerPath: 'loop/3/renamed',
  };
  assert.equal(callLabels(reflection, []).session, null);
  assert.equal(
    callLabels({ ...reflection, triggerPath: null }, []).session,
    null,
  );
});

test('third-party Agents are identified by contract rather than implementation name', () => {
  const parent = call('parent', 'proposer.agent', 'root', 'loop/0/propose');
  const agent = {
    ...call('child', 'vendor.custom-backend', 'parent', 'call-parent'),
    contractId: 'contract.agent',
  };
  assert.equal(ownerCallId(agent, [parent, agent]), 'parent');
  assert.equal(callLabels(agent, [parent, agent]).title, 'Proposer');
});

test('infra business bindings retain their role for agent-prefixed plugin IDs', () => {
  const proposer = {
    ...call('p', 'agent.infra-decision-proposer', 'root', 'steps/propose'),
    contractId: 'contract.proposer',
    bindingId: 'proposer',
  };
  assert.equal(callLabels(proposer, [proposer]).title, 'Proposer');
});

test('a benchmark inherits its sampling Session without losing its own role', () => {
  const sample = call(
    'call-sample',
    'measurement.infra-sampling',
    'root',
    'steps/exploration/iteration-1/evaluate_batch/iteration-0/evaluate',
  );
  sample.sessionId = 'session-2';
  const benchmark = call(
    'call-bench',
    'evaluator.inferencebench',
    sample.callId,
    sample.callId,
  );
  const labels = callLabels(benchmark, [sample, benchmark]);
  assert.equal(labels.session, 'Session 2');
  assert.equal(labels.title, 'Evaluator');
});
