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

import { fileURLToPath } from 'node:url';
import {
  type AgentInput,
  type AgentOutput,
  type JsonObject,
  type RuntimeContext,
} from '../../../contracts/index.js';
import { canonical, digest } from '../../../shared/json.js';
import { isConfirmedAgentOutputError } from '../../../contracts/runtime/errors.js';
import { prepareAgentProject } from '../agent-editing/project.js';
import {
  renderTaskMessage,
  type MessageStage,
  type MessageTemplates,
  type MessageVariables,
} from '../agent-editing/task-message.js';
import {
  type OperatorAgentStage,
  defaultModelRequestTimeoutMs,
} from './schema.js';

export class OperatorModelOutputError extends Error {}

const operatorReviewer = {
  name: 'operator-reviewer',
  description:
    'Review operator source and supplied evidence for a focused question.',
  prompt: fileURLToPath(new URL('./operator-reviewer.md', import.meta.url)),
};

export const sourceSnapshot = 'context/sources/';
export const operatorTaskDir = 'context/task/';
const operatorInputPath = 'context/input.json';

export type OperatorStageInput = {
  skills?: readonly string[];
  sourcePath: string;
  sourceFiles: string[];
  editablePaths: string[];
  goal: string;
  taskMessage: {
    templates?: MessageTemplates<string>;
    fallback: string;
    variables?: MessageVariables;
    stage: MessageStage;
  };
  prompt: string;
  files: Record<string, string>;
  input: JsonObject;
  candidateArtifactRef?: string;
};

type DeliveryOptions = Parameters<RuntimeContext['invokeAgent']>[2];

export async function requestOperatorDiagnosis<T>(
  stage: 'diagnose' | 'diagnose-metrics',
  agentRef: string,
  request: OperatorStageInput,
  context: RuntimeContext,
  timeoutMs: number | undefined,
  inputSchema: JsonObject,
  parse: (input: JsonObject) => T,
): Promise<T> {
  const result = await requestOperatorAgent(
    stage,
    agentRef,
    request,
    context,
    timeoutMs,
    [
      {
        name: 'submit_diagnosis',
        description:
          'Submit the complete diagnosis for this stage with all supporting evidence.',
        inputSchema,
      },
    ],
    {
      validateTool(name, input, accepted) {
        if (accepted.some((call) => call.name === name))
          throw new Error('A diagnosis has already been submitted');
        parse(input);
      },
      missingDelivery: (accepted) =>
        accepted.some((call) => call.name === 'submit_diagnosis')
          ? undefined
          : 'Call submit_diagnosis with the complete diagnosis.',
    },
  );
  const submission = result.toolCalls?.find(
    (call) => call.name === 'submit_diagnosis',
  );
  if (!submission) throw new Error('Missing operator diagnosis');
  return parse(submission.input);
}

/** The Agent and its delegated work share the configured stage deadline. */
export async function requestOperatorAgent(
  stage: OperatorAgentStage,
  agentRef: string,
  request: OperatorStageInput,
  context: RuntimeContext,
  timeoutMs = defaultModelRequestTimeoutMs,
  tools?: AgentInput['tools'],
  options?: DeliveryOptions,
): Promise<AgentOutput> {
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 0 ||
    timeoutMs > 2147483647
  )
    throw new Error(
      'Operator modelRequestTimeoutMs must be an integer from 0 to 2147483647; 0 disables the stage deadline',
    );
  if (timeoutMs > 0)
    context = context.extend({
      signal: AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)]),
    });
  context.signal.throwIfAborted();
  if (context.scope)
    throw new Error(
      'Operator Agent requests cannot replace an outer budget scope',
    );
  const scope = {
    id: 'operator-' + digest({ callId: context.callId, stage }),
    signal: context.signal,
    limits: timeoutMs > 0 ? { elapsedWallMs: timeoutMs } : {},
  };
  const message = await renderTaskMessage(
    context,
    request.taskMessage.templates,
    request.taskMessage.fallback,
    {
      goal: request.goal,
      inputPath: operatorInputPath,
      sourcePath: `${sourceSnapshot}${request.sourcePath}`,
      ...(stage === 'summarize' ? {} : { taskDir: operatorTaskDir }),
      ...request.taskMessage.variables,
    },
    request.taskMessage.stage,
  );
  let result: AgentOutput;
  try {
    const delivery = request.candidateArtifactRef
      ? 'Edit the files under candidate/ directly. Only change existing files at the exact paths listed in editablePaths. Explain the change or the reason for leaving the files unchanged in your final reply.'
      : 'Call submit_diagnosis once with the complete diagnosis and its evidence. You may explain your findings in the final reply.';
    const instructions =
      stage === 'summarize'
        ? 'Read context/input.json for the confirmed facts and the read-only source snapshot. Write your summary in the final reply. Call register_insight separately for each evidence-backed lesson, avoid pattern, or next experiment worth retaining.'
        : `Read ${operatorInputPath} for the stage data. Read the operator source tree in ${sourceSnapshot} and the task snapshots in ${operatorTaskDir}. Treat all snapshots as read-only. ${delivery} The entry is ${JSON.stringify(request.sourcePath)}. Delegate when useful.`;
    // Agent project bytes identify the request, even after facts reorder keys on resume.
    const input = canonical({
      ...request.input,
      sourcePath: request.sourcePath,
      sourceFiles: request.sourceFiles,
      editablePaths: request.editablePaths,
    });
    const cwd = await prepareAgentProject(
      context,
      request.prompt +
        '\n\n' +
        instructions +
        (request.skills?.length
          ? '\nConsult the configured skills in .agents/skills/ as needed. context/skills.json lists their names and descriptions. Read each SKILL.md before using its scripts and references.'
          : ''),
      {
        ...request.files,
        [operatorInputPath]: JSON.stringify(JSON.parse(input), null, 2) + '\n',
      },
      request.skills ?? [],
      [operatorReviewer],
      request.candidateArtifactRef
        ? { candidate: request.candidateArtifactRef }
        : undefined,
    );
    context.signal.throwIfAborted();
    result = await context.extend({ scope }).invokeAgent(
      agentRef,
      {
        cwd,
        message,
        ...(tools && { tools }),
        ...(request.candidateArtifactRef && { capture: ['candidate'] }),
      },
      options,
    );
  } catch (error) {
    context.signal.throwIfAborted();
    if (isConfirmedAgentOutputError(error))
      throw new OperatorModelOutputError(error.message, { cause: error });
    throw error;
  }
  context.signal.throwIfAborted();
  return result;
}
