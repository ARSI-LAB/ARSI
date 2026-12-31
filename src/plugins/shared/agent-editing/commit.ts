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
  OperationRejectedError,
  type AgentDeliveryOptions,
  type ApplicationOutput,
  type Candidate,
  type JsonObject,
  type RuntimeContext,
} from '../../../contracts/index.js';
import { digest } from '../../../shared/json.js';
import { optionalFact } from '../../../shared/optional-fact.js';
import { normalizeAgentArtifact } from './file-modes.js';

export function candidateEditDelivery(
  context: RuntimeContext,
  parent: Candidate,
  editConstraints?: JsonObject,
): AgentDeliveryOptions {
  return {
    async validateFile(_path, artifactRef, signal) {
      const normalized = await normalizeAgentArtifact(
        context,
        parent.artifactRef,
        artifactRef,
      );
      if (normalized === parent.artifactRef) return;
      await context.extend({ signal }).application({
        action: 'validate',
        parentCandidateRef: parent.ref,
        artifactRef: normalized,
        ...(editConstraints && { editConstraints }),
      });
    },
  };
}

export async function commitEdit(
  context: RuntimeContext,
  parent: Candidate,
  snapshotRef: string,
  index: number,
  item: { artifactRef: string },
  editConstraints?: JsonObject,
): Promise<
  Extract<ApplicationOutput, { action: 'commit' }> &
    (
      | { status: 'created'; diffRef: string }
      | { status: 'no-change'; diffRef: null }
    )
> {
  const parentCandidateRef = parent.ref;
  const artifactRef = await normalizeAgentArtifact(
    context,
    parent.artifactRef,
    item.artifactRef,
  );
  if (artifactRef === parent.artifactRef)
    return {
      action: 'commit',
      status: 'no-change',
      candidateRef: parentCandidateRef,
      diffRef: null,
    };
  const ref =
    'edit-' +
    digest({
      call: context.callId,
      snapshotRef,
      index,
      parentCandidateRef,
      editConstraints: editConstraints ?? {},
    });
  const outcome = await optionalFact(context.facts, 'edit-acceptance', ref);
  if (typeof outcome?.error === 'string')
    throw new OperationRejectedError(outcome.error);
  const workspace = await context.workspaces.create(
    artifactRef,
    parentCandidateRef,
    ref,
  );
  try {
    const committed = await context.application({
      action: 'commit',
      parentCandidateRef,
      editRef: workspace.ref,
      ...(editConstraints ? { editConstraints } : {}),
    });
    // The Application contract is checked by the Manager.
    if (committed.action !== 'commit')
      throw new Error('Application did not return a commit result');
    const { status, candidateRef, diffRef } = committed;
    if (typeof candidateRef !== 'string')
      throw new Error('Application did not return a candidate reference');
    if (status === 'created' && typeof diffRef === 'string')
      return { action: 'commit', status, candidateRef, diffRef };
    if (status === 'no-change' && diffRef === null)
      return { action: 'commit', status, candidateRef, diffRef };
    throw new Error('Invalid Application commit result');
  } catch (error) {
    if (error instanceof OperationRejectedError)
      await context.facts.write('edit-acceptance', ref, {
        error: error.message,
      });
    throw error;
  } finally {
    await context.workspaces.release(workspace.ref);
  }
}
