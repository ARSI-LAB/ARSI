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
import type { RuntimeEvolutionAgentConfig } from './schema.js';
import type {
  OperationDefinition,
  ReflectionInput,
  ReflectionOutput,
} from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import { editResource } from '../shared/agent-editing/index.js';
import {
  evolutionContext,
  evolutionTaskVariables,
} from '../shared/agent-editing/evolution-context.js';
import { renderTaskMessage } from '../shared/agent-editing/task-message.js';
import { checkReflectionAgent } from './doctor.js';

export const reflectionReviewer = {
  name: 'reflection-reviewer',
  description:
    'Review a focused Reflection question against the authorized workspace evidence.',
  prompt: fileURLToPath(new URL('./reviewer.md', import.meta.url)),
};

export const createReflectionAgent: OperationDefinition<
  ReflectionInput,
  ReflectionOutput,
  RuntimeEvolutionAgentConfig
>['create'] = async (config, ctx) => {
  ctx.event?.on('rsi/doctor', checkReflectionAgent);
  return {
    async execute(input, context) {
      const evidence = await evolutionContext(
        'reflection',
        input.evidenceRefs,
        context,
      );
      const permissions = input.editConstraints.evolutionPermissions;
      const message = await renderTaskMessage(
        context,
        config.messageTemplates,
        `Check the available tools and edit permissions. Use the supplied evidence to decide whether a revision would help achieve this objective.\n\n${input.goal}`,
        evolutionTaskVariables(input.goal, evidence),
      );
      const updated = await editResource(
        config,
        input,
        input.resourceRef,
        context,
        permissions
          ? `Initial editConstraints.evolutionPermissions from the Runtime\n${JSON.stringify(permissions)}\nThe manifest covers resources and configuration only. Refresh plugin_inspect before scaffolding or binding.\n\n${message}`
          : message,
        evidence,
        [reflectionReviewer],
      );
      if (updated.changeRef !== null)
        return {
          status: 'proposed',
          proposal: {
            ...(input.draftId ? { draftId: input.draftId } : {}),
            parentRevisionRefs: input.parentRevisionRefs,
            resourceRef: string(updated.resourceRef),
            changeRef: updated.changeRef,
          },
          reason: updated.reason,
        };
      return {
        status: 'no-change',
        proposal: null,
        reason: updated.reason,
      };
    },
    async dispose() {},
  };
};
