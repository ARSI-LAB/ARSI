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

import type { AgentEditingConfig } from './schema.js';
import type {
  ArtifactSelectorInput,
  ArtifactSelectorOutput,
  OperationDefinition,
} from '../../contracts/index.js';
import { recordSchema } from '../../contracts/models/measurement.js';
import { digest } from '../../shared/json.js';
import { loadAgentPrompt } from '../shared/agent-editing/index.js';
import { prepareAgentProject } from '../shared/agent-editing/project.js';
import { agentEditorDoctorRules } from '../shared/agent-editing/doctor.js';
import { renderTaskMessage } from '../shared/agent-editing/task-message.js';

export const createArtifactSelector: OperationDefinition<
  ArtifactSelectorInput,
  ArtifactSelectorOutput,
  AgentEditingConfig
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', (request) =>
    agentEditorDoctorRules(request),
  );
  return {
    async execute(input, context) {
      const candidatesPath = 'context/candidates.json';
      const message = await renderTaskMessage(
        context,
        config.messageTemplates,
        `Compare the anonymized candidate deliverables in ${candidatesPath} using this rubric:\n\n${input.rubric}`,
        {
          rubric: input.rubric,
          candidateCount: input.candidates.length,
          candidatesPath,
        },
      );
      const candidates = input.candidates
        .map((candidate, index) => ({
          ...candidate,
          originalIndex: index,
        }))
        .sort((a, b) =>
          digest({
            callId: context.callId,
            index: a.originalIndex,
          }).localeCompare(
            digest({ callId: context.callId, index: b.originalIndex }),
          ),
        );
      const views = await Promise.all(
        candidates.map(async (c, index) => ({
          label: index,
          delivery: await context.readEvidence([c.measurementRef], {
            view: 'delivery',
          }),
        })),
      );
      const prompt = await loadAgentPrompt(config);
      const cwd = await prepareAgentProject(
        context,
        `${prompt}\n\nRead ${candidatesPath} for the anonymized candidate views. Each entry has a numeric label and its delivery evidence. Call select once with the winning label and explain your decision in the final reply.`,
        { [candidatesPath]: JSON.stringify(views, null, 2) },
        config.skills ?? [],
        [],
      );
      const result = await context.invokeAgent(
        config.agentRef ?? 'agent.default',
        {
          message,
          cwd,
          tools: [
            {
              name: 'select',
              description:
                'Choose one of the displayed anonymous candidate labels.',
              inputSchema: recordSchema({
                label: {
                  type: 'integer',
                  minimum: 0,
                  maximum: candidates.length - 1,
                },
              }),
            },
          ],
        },
        {
          validateTool(name, _input, accepted) {
            if (accepted.some((call) => call.name === name))
              throw new Error('A label has already been selected');
          },
          missingDelivery(accepted, text) {
            if (!accepted.some((call) => call.name === 'select'))
              return 'Call select with one displayed label.';
            if (!text.trim())
              return 'The selection is recorded. Explain your decision in the final reply.';
          },
        },
      );
      const selectedIndex = result.toolCalls?.find(
        (call) => call.name === 'select',
      )?.input.label;
      const selected =
        typeof selectedIndex === 'number' && candidates[selectedIndex];
      if (!selected)
        throw new Error('Missing valid anonymous candidate selection');
      const decisionRef = await services.artifacts.putJson({
        kind: 'artifact-decision',
        candidates: candidates.map((candidate) => ({
          candidateRef: candidate.candidateRef,
          measurementRef: candidate.measurementRef,
          originalIndex: candidate.originalIndex,
        })),
        selectedIndex,
        reason: result.text,
      });
      return {
        candidateRef: selected.candidateRef,
        measurementRef: selected.measurementRef,
        decisionRef,
      };
    },
    async dispose() {},
  };
};
