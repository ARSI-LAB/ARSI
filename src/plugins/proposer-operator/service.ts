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
  type Candidate,
  type JsonObject,
  type OperationDefinition,
  type OperatorProposerInput,
  type OperatorProposerOutput,
  type RuntimeContext,
} from '../../contracts/index.js';
import { literalPathPattern } from '../shared/file-application/target.js';
import { readFileEdit } from '../shared/agent-editing/index.js';
import {
  candidateEditDelivery,
  commitEdit,
} from '../shared/agent-editing/commit.js';
import type { OperatorProposerConfig, AnalysisReceipt } from './schema.js';
import {
  readOperatorCandidate,
  readOperatorArtifact,
  readAssessment,
  operatorScalar,
  assertOperatorConditions,
} from '../shared/operator-attempt/service.js';
import {
  OperatorModelOutputError,
  requestOperatorAgent,
} from '../shared/operator-attempt/agent.js';
import { readHardwareContext, loadOperatorResources } from './resources.js';
import { operatorSnapshot } from './source-snapshot.js';
import { prepareStatic } from './static-analysis.js';
import { prepareMetrics } from './metrics-analysis.js';
import { checkOperatorProposer } from './doctor.js';

async function commitOperatorEdits(
  response: JsonObject,
  parent: Candidate,
  analysisRef: string,
  action: 'propose' | 'repair',
  editConstraints: JsonObject,
  context: RuntimeContext,
): Promise<OperatorProposerOutput> {
  const snapshot = await readFileEdit(response, context);
  const [item] = snapshot.items;
  if (snapshot.items.length !== 1 || !item)
    throw new Error('Operator edit snapshot must contain exactly one item');
  if ('error' in item) throw new OperationRejectedError(item.error);
  const result = await commitEdit(
    context,
    parent,
    snapshot.ref,
    0,
    item,
    editConstraints,
  );
  const rationale =
    item.reason ||
    (result.status === 'created'
      ? 'Updated operator source.'
      : 'No operator source changed.');
  if (result.status === 'created')
    return {
      action,
      status: 'created',
      candidateRef: result.candidateRef,
      diffRef: result.diffRef,
      rationale,
      analysisRef,
      reasonCode: 'created',
    };
  if (result.candidateRef !== parent.ref)
    throw new Error('Invalid operator no-change commit');
  return {
    action,
    status: 'no-change',
    candidateRef: result.candidateRef,
    diffRef: null,
    rationale,
    analysisRef,
    reasonCode: 'no-supported-change',
  };
}

async function assertRepair(
  failed: Candidate,
  rootRef: string,
  repairIndex: number,
  baseline: JsonObject,
  measured: JsonObject,
  context: RuntimeContext,
): Promise<void> {
  if (operatorScalar(measured, 'candidateValid') !== 0)
    throw new Error('Operator repair requires a confirmed candidate failure');
  assertOperatorConditions(
    await readOperatorArtifact(baseline, 'conditions', context),
    await readOperatorArtifact(measured, 'conditions', context),
  );
  let cursor = failed;
  for (let depth = 0; depth < repairIndex; depth++) {
    if (cursor.parentRef === null)
      throw new Error('Operator repair ancestry mismatch');
    cursor = await readOperatorCandidate(cursor.parentRef, context);
  }
  if (cursor.ref !== rootRef)
    throw new Error('Operator repair index does not match parent chain');
}

async function proposalFailure(
  input: OperatorProposerInput,
  parentRef: string,
  analysisRef: string,
  error: Error,
  reasonCode: Extract<
    OperatorProposerOutput,
    { status: 'failed' }
  >['reasonCode'],
  context: RuntimeContext,
): Promise<OperatorProposerOutput> {
  const errorRef = await context.artifacts.putJson({
    schemaVersion: 'rsi.operator-model-error/v1',
    experimentId: context.experimentId,
    phase: input.phase,
    ...(input.phase === 'static'
      ? { attempt: input.attempt }
      : { round: input.round }),
    stage: input.action,
    message: error.message,
  });
  return {
    action: input.action,
    status: 'failed',
    candidateRef: parentRef,
    diffRef: null,
    analysisRef,
    errorRef,
    reasonCode,
    rationale: error.message,
  };
}

export const createOperatorProposer: OperationDefinition<
  OperatorProposerInput,
  OperatorProposerOutput,
  OperatorProposerConfig
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', checkOperatorProposer);
  const hardware =
    config.hardwareContextFile === undefined
      ? null
      : await readHardwareContext(config.hardwareContextFile);
  return {
    async execute(input, context) {
      context.signal.throwIfAborted();
      const loaded = await loadOperatorResources(config);
      const receipt: AnalysisReceipt = {
        analysisRef:
          input.action === 'propose' && input.phase === 'metrics'
            ? null
            : input.analysisRef,
      };
      try {
        const prepared =
          input.phase === 'static'
            ? await prepareStatic(
                config,
                hardware,
                input,
                context,
                loaded,
                receipt,
              )
            : await prepareMetrics(
                config,
                hardware,
                input,
                context,
                loaded,
                receipt,
              );
        if (input.action === 'propose' && prepared.noChange)
          return {
            action: 'propose',
            status: 'no-change',
            candidateRef: prepared.parent.ref,
            diffRef: null,
            rationale: prepared.noChange.rationale,
            analysisRef: prepared.analysisRef,
            reasonCode: prepared.noChange.reasonCode,
          };
        let parent = prepared.parent;
        if (input.action === 'repair') {
          parent = await readOperatorCandidate(
            input.failedCandidateRef,
            context,
          );
          await assertRepair(
            parent,
            prepared.parent.ref,
            input.repairIndex,
            prepared.baseline,
            await readAssessment(input.measurementRef, parent.ref, context),
            context,
          );
        }
        const stage = input.action === 'propose' ? 'generate' : 'repair';
        const snapshot = await operatorSnapshot(
          parent,
          config,
          prepared.baseline,
          context,
        );
        const editablePaths = snapshot.editablePaths;
        if (!editablePaths.length)
          throw new Error('Kernel Target permits no source modifications');
        const editConstraints = {
          allowedPaths: editablePaths.map(literalPathPattern),
          maxChangedFiles: editablePaths.length,
        };
        const response = await requestOperatorAgent(
          stage,
          config.agentRef,
          {
            goal: input.goal,
            skills: config.skills,
            taskMessage: {
              templates: config.messageTemplates,
              fallback:
                (stage === 'generate'
                  ? 'Propose an operator optimization for this objective:'
                  : 'Repair the failed operator candidate for this objective:') +
                `\n\n${input.goal}`,
              stage: {
                name: input.phase === 'static' ? stage : `${stage}-metrics`,
                variables: {
                  ...(input.phase === 'static'
                    ? { attempt: input.attempt }
                    : { round: input.round }),
                  ...(input.action === 'repair'
                    ? { repairIndex: input.repairIndex }
                    : prepared.generationVariables),
                  editablePaths: editablePaths
                    .map((path) => `- ${path}`)
                    .join('\n'),
                },
              },
            },
            prompt:
              (stage === 'generate'
                ? prepared.generatePrompt
                : loaded.prompts.repair) +
              '\n\n' +
              loaded.guidelines,
            ...snapshot,
            input: {
              stage,
              ...prepared.generationContext,
              evidence:
                input.action === 'repair'
                  ? await context.readEvidence([input.measurementRef], {
                      view: 'training-summary',
                    })
                  : null,
              target: (await context.applicationMetadata()).target ?? null,
              editConstraints,
            },
            candidateArtifactRef: parent.artifactRef,
          },
          context,
          config.modelRequestTimeoutMs,
          undefined,
          candidateEditDelivery(context, parent, editConstraints),
        );
        return await commitOperatorEdits(
          response,
          parent,
          prepared.analysisRef,
          input.action,
          editConstraints,
          context,
        );
      } catch (error) {
        if (
          !(
            error instanceof OperatorModelOutputError ||
            error instanceof OperationRejectedError
          ) ||
          receipt.analysisRef === null
        )
          throw error;
        return proposalFailure(
          input,
          input.action === 'repair'
            ? input.failedCandidateRef
            : input.phase === 'static'
              ? input.entryCandidateRef
              : input.parentCandidateRef,
          receipt.analysisRef,
          error,
          receipt.diagnosisIncomplete
            ? 'diagnosis-unavailable'
            : 'invalid-model-output',
          context,
        );
      }
    },
    async dispose() {},
  };
};
