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
  parseFileTree,
  OperationRejectedError,
  type AgentInput,
  type Candidate,
  type ProposerInput,
  type ProposerOutput,
  type RuntimeContext,
} from '../../contracts/index.js';
import type { FileTreeArtifact } from '../../contracts/models/file-tree.js';
import {
  candidateEditDelivery,
  commitEdit,
} from '../shared/agent-editing/commit.js';
import type { AgentEditingConfig } from './schema.js';

type Proposal = { artifact: FileTreeArtifact; description: string };

// Validate inside the managed delivery budget. A recovered, sealed response
// may skip the validator, so publication is derived from the returned text.
export async function requestJsonProposal(
  config: AgentEditingConfig,
  context: RuntimeContext,
  input: ProposerInput,
  parent: Candidate,
  request: AgentInput,
  parse: (text: string) => Proposal,
): Promise<ProposerOutput> {
  const delivery = candidateEditDelivery(
    context,
    parent,
    input.editConstraints,
  );
  const result = await context.invokeAgent(
    config.agentRef ?? 'agent.default',
    input.observations?.trainingAnalysis
      ? {
          ...request,
          message: `Training observations to check against the supplied evidence\n${JSON.stringify(input.observations.trainingAnalysis)}\n\n${request.message}`,
        }
      : request,
    {
      async missingDelivery(_accepted, text, signal) {
        let proposal: Proposal;
        try {
          proposal = parse(text);
        } catch {
          return 'Return a valid JSON proposal matching the requested schema and authorized edits.';
        }
        const ref = await context.artifacts.putJson(proposal.artifact);
        try {
          await delivery.validateFile!('candidate', ref, signal);
        } catch (error) {
          if (!(error instanceof OperationRejectedError)) throw error;
          return 'Revise the proposed edits. ' + error.message;
        }
        return undefined;
      },
    },
  );
  const { artifact, description: rationale } = parse(result.text);
  const artifactRef = await context.artifacts.putJson(artifact);
  const { candidateRef, diffRef } = await commitEdit(
    context,
    parent,
    artifactRef,
    0,
    { artifactRef },
    input.editConstraints,
  );
  return diffRef === null
    ? { status: 'no-change', candidateRef, diffRef, rationale }
    : { status: 'created', candidateRef, diffRef, rationale };
}

export function editTree(
  tree: ReturnType<typeof parseFileTree>,
  path: string,
  base64: string,
  description: string,
) {
  const files = tree.files.filter((file) => file.path !== path);
  files.push({
    path,
    base64,
    mode: tree.files.find((file) => file.path === path)?.mode ?? 0o644,
  });
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { artifact: parseFileTree({ kind: 'file-tree', files }), description };
}
