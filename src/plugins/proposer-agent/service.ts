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

import { createWorkerProposer } from './worker-proposer.js';
import type { AgentEditingConfig } from './schema.js';
import {
  OperationRejectedError,
  parseFileTree,
  type OperationDefinition,
  type ProposerInput,
  type ProposerOutput,
} from '../../contracts/index.js';
import type { FileTreeFile } from '../../contracts/models/file-tree.js';
import { changedFilePaths, filesByPath } from '../../shared/file-tree-diff.js';
import { object, string } from '../../shared/json.js';
import {
  agentEvidencePath,
  agentInputPath,
  editEvidenceRefs,
  requestFileEdit,
  type ReadOnlyEditContext,
} from '../shared/agent-editing/index.js';
import {
  candidateEditDelivery,
  commitEdit,
} from '../shared/agent-editing/commit.js';
import { renderTaskMessage } from '../shared/agent-editing/task-message.js';
import { proposerExecutionContext } from './execution-context.js';
import { metricEvidence } from './metric-evidence.js';
import { proposeAuthored } from './authored.js';
import { proposeSkill } from './skill.js';
import { proposeSingleSource } from './source.js';
import { checkProposerAgent } from './doctor.js';

export const createProposerAgent: OperationDefinition<
  ProposerInput,
  ProposerOutput,
  AgentEditingConfig
>['create'] = async (config, services) => {
  if (services.pluginResources)
    return createWorkerProposer(config, services.pluginResources);
  services.event?.on('rsi/doctor', checkProposerAgent);
  return {
    async execute(input, context) {
      const parent = await context.readCandidate(input.parent);
      if (config.delivery === 'skill')
        return proposeSkill(config, context, input, parent);
      const metadata = await context.applicationMetadata();
      if (config.delivery === 'authored')
        return proposeAuthored(config, context, input, parent, metadata.target);
      if (config.delivery === 'files') {
        const proposal = await proposeSingleSource(
          config,
          context,
          input,
          parent,
          metadata.target,
        );
        if (proposal) return proposal;
      }
      const refs = editEvidenceRefs(input);
      const view = config.evidenceView ?? 'execution';
      const detailed =
        view === 'training-summary'
          ? undefined
          : proposerExecutionContext(
              object(
                await context.readEvidence(refs, { format: 'files', view }),
              ),
            );
      const evidenceContext: ReadOnlyEditContext = detailed ?? {
        files: {},
        evidence: await context.readEvidence(refs, { view }),
        input: {},
      };
      if (
        view !== 'execution' &&
        (!context.grantedServices ||
          context.grantedServices.includes('readMeasurement'))
      ) {
        const metricPath = 'context/metrics.json';
        // File projections resolve evidence-view references to the measurements they authorize.
        const metricRefs = detailed
          ? detailed.evidence.measurements.map((m) => string(m.measurementRef))
          : refs;
        evidenceContext.files[metricPath] = JSON.stringify(
          await metricEvidence(metricRefs, context),
        );
        evidenceContext.input.metricEvidencePath = metricPath;
        evidenceContext.input.metricEvidenceInstruction =
          'Read actual metric values, units and evaluator-provided environment summaries here before researching options. Missing metrics or environment fields are unknown; resource verification does not prove flag activation.';
      }
      const delivery = candidateEditDelivery(
        context,
        parent,
        input.editConstraints,
      );
      if (
        view === 'training-summary' &&
        refs.length &&
        object(evidenceContext.evidence).truncated === true
      ) {
        delivery.query = {
          tool: {
            name: 'training_detail',
            description:
              'Focus a bounded training summary on one task. Use its measurementRef and item ID from context/measurements.json.',
            inputSchema: {
              type: 'object',
              properties: {
                measurementRef: { type: 'string', enum: refs },
                itemId: { type: 'string', minLength: 1 },
              },
              required: ['measurementRef', 'itemId'],
              additionalProperties: false,
            },
          },
          execute(data, signal) {
            const ref = string(data.measurementRef);
            if (!refs.includes(ref))
              throw new Error('Training detail outside proposal evidence');
            return context
              .extend({ signal })
              .readEvidence([ref], { view, itemIds: [string(data.itemId)] });
          },
        };
      }
      const snapshot = await requestFileEdit(
        config,
        { ...input, target: metadata.target },
        parent.artifactRef,
        context,
        await renderTaskMessage(
          context,
          config.messageTemplates,
          `Propose candidate improvements for the following objective:\n\n${input.goal}`,
          {
            goal: input.goal,
            inputPath: agentInputPath,
            evidencePath: agentEvidencePath,
            proposalLimit: input.maxCandidates ?? 1,
          },
        ),
        evidenceContext,
        config.subagents ?? [],
        delivery,
      );
      const candidates: Extract<
        ProposerOutput,
        { status: 'batch' }
      >['candidates'] = [];
      const rejected: string[] = [];
      const unchanged: string[] = [];
      let parentFiles: Map<string, FileTreeFile> | undefined;
      for (const [index, item] of snapshot.items.entries()) {
        context.signal.throwIfAborted();
        const slot = String(index + 1).padStart(2, '0');
        if ('error' in item) {
          rejected.push(`Candidate ${slot}: ${item.error}`);
          continue;
        }
        const committed = await commitEdit(
          context,
          parent,
          snapshot.ref,
          index,
          item,
          input.editConstraints,
        ).catch((error: unknown) => {
          if (!(error instanceof OperationRejectedError)) throw error;
          rejected.push(`Candidate ${slot}: ${error.message}`);
        });
        if (!committed) continue;
        if (committed.status === 'no-change') {
          if (item.reason) unchanged.push(item.reason);
          continue;
        }
        const { candidateRef, diffRef } = committed;
        candidates.push({
          candidateRef,
          diffRef,
          rationale: item.reason || (await describeChanges(item.artifactRef)),
        });
      }

      if (input.maxCandidates !== undefined && candidates.length)
        return { status: 'batch', candidates };
      if (candidates[0]) return { status: 'created', ...candidates[0] };
      if (rejected.length)
        throw new OperationRejectedError(rejected.join('\n'));
      return {
        status: 'no-change',
        candidateRef: parent.ref,
        diffRef: null,
        rationale:
          snapshot.text.trim() ||
          unchanged.join('\n\n') ||
          'No candidate files changed.',
      };

      async function describeChanges(artifactRef: string): Promise<string> {
        const beforeFiles = (parentFiles ??= filesByPath(
          parseFileTree(await context.artifacts.readJson(parent.artifactRef))
            .files,
        ));
        const after = filesByPath(
          parseFileTree(await context.artifacts.readJson(artifactRef)).files,
        );
        const paths = [...changedFilePaths(beforeFiles, after)];
        if (!paths.length) return 'Updated candidate files.';
        const extra = paths.length > 5 ? ` and ${paths.length - 5} more` : '';
        return `Changed ${paths.slice(0, 5).join(', ')}${extra}.`;
      }
    },
    async dispose() {},
  };
};
