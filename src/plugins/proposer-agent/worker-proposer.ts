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
  type ProposerInput,
  type ProposerOutput,
  type Operation,
} from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { excerpt } from '../../shared/excerpt.js';
import type { AgentEditingConfig } from './schema.js';

/** The dynamic plugin API accepts JSON messages and edits. The host retains the project and commit tools. */
export function createWorkerProposer(
  config: AgentEditingConfig,
  resources: Readonly<Record<string, string>>,
): Operation<ProposerInput, ProposerOutput> {
  const agentRef = string(config.agentRef, 'Dynamic proposer agentRef');
  if (!Object.hasOwn(resources, config.prompt))
    throw new Error('Dynamic proposer needs a sealed prompt resource');
  const prompt = string(resources[config.prompt], 'Dynamic proposer prompt');
  if (
    config.skills?.length ||
    config.subagents?.length ||
    config.messageTemplates ||
    config.evidenceView !== 'training-summary'
  )
    throw new Error(
      'Dynamic proposer requires training-summary and does not support host skills, subagents or templates',
    );
  return {
    async dispose() {},
    async execute(input, ctx) {
      const parent = await ctx.readCandidate(input.parent);
      const metadata = await ctx.applicationMetadata();
      const tree = parseFileTree(
        await ctx.artifacts.readJson(parent.artifactRef),
      );
      const evidence = input.evidenceRefs.length
        ? await ctx.readEvidence(input.evidenceRefs, {
            view: 'training-summary',
            maxBytes: 24000,
          })
        : [];
      const message = [
        prompt,
        input.goal,
        'Return only a JSON object with a rationale string and an edits array. Each edit has a relative path and complete UTF-8 content. Use null content for deletion or an empty array for no change. Only edit files permitted by the target and edit constraints.',
        excerpt(
          JSON.stringify({
            target: metadata.target ?? null,
            editConstraints: input.editConstraints ?? null,
            observations: input.observations ?? null,
            evidence,
            files: tree.files.map((f) => ({
              path: f.path,
              content: Buffer.from(f.base64, 'base64').toString('utf8'),
            })),
          }),
          60000,
        ),
      ].join('\n');
      const agent = await ctx.invokeAgent(agentRef, {
        cwd: ctx.directory,
        message,
      });
      const proposal = object(JSON.parse(agent.text), 'Dynamic proposal');
      const rationale = string(proposal.rationale, 'rationale');
      if (!Array.isArray(proposal.edits))
        throw new Error('Expected proposal edits');
      const files = new Map(tree.files.map((file) => [file.path, file]));
      const seen = new Set<string>();
      for (const item of proposal.edits) {
        const edit = object(item, 'proposal edit');
        const path = string(edit.path, 'edit path');
        if (seen.has(path)) throw new Error('Duplicate edit path ' + path);
        seen.add(path);
        if (edit.content === null) {
          if (!files.delete(path))
            throw new Error('Missing deletion target ' + path);
        } else {
          if (typeof edit.content !== 'string')
            throw new Error('Invalid edit content');
          files.set(path, {
            path,
            mode: files.get(path)?.mode ?? 0o644,
            base64: Buffer.from(edit.content, 'utf8').toString('base64'),
          });
        }
      }
      const unchanged = {
        status: 'no-change' as const,
        candidateRef: parent.ref,
        diffRef: null,
        rationale,
      };
      if (
        files.size === tree.files.length &&
        tree.files.every((f) => files.get(f.path)?.base64 === f.base64)
      )
        return unchanged;
      const edited = parseFileTree({
        kind: 'file-tree',
        files: Array.from(files.keys())
          .sort()
          .map((path) => files.get(path)),
      });
      const result = await ctx.application({
        action: 'proposeCandidate',
        parentCandidateRef: parent.ref,
        tree: edited,
      });
      if (result.status === 'no-change') return unchanged;
      return {
        status: 'created',
        candidateRef: string(result.candidateRef),
        diffRef: string(result.diffRef),
        rationale,
      };
    },
  };
}
