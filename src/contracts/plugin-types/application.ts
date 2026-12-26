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

import type { JsonObject } from '../json.js';
import { defineContract } from '../contract.js';
import type { Operation, OperationDefinition } from '../operation.js';
import type { RuntimeContext } from '../runtime/context.js';

export type ApplicationInput =
  | { action: 'initialize' }
  | {
      action: 'validate';
      parentCandidateRef: string;
      artifactRef: string;
      editConstraints?: JsonObject;
    }
  | {
      action: 'commit';
      parentCandidateRef: string;
      editRef: string;
      editConstraints?: JsonObject;
    }
  | {
      action: 'acquire';
      candidateRef: string;
      instanceId: string;
      capability: string;
    }
  | { action: 'release'; instanceId: string };

export type ApplicationOutput =
  | { action: 'validate' }
  | {
      action: 'initialize';
      initialCandidateRef: string;
      target: JsonObject;
      capabilities: string[];
    }
  | {
      action: 'commit';
      status: 'created' | 'no-change';
      candidateRef: string;
      diffRef: string | null;
    }
  | { action: 'acquire'; instanceId: string; execution: JsonObject }
  | { action: 'release'; instanceId: string; status: 'released' };

type Action = ApplicationInput['action'];
type ActionInputs = { [A in Action]: Extract<ApplicationInput, { action: A }> };
type ActionOutputs = {
  [A in Action]: Extract<ApplicationOutput, { action: A }>;
};

export type ApplicationActions<State = void> = {
  [A in Action]: (
    input: ActionInputs[A],
    context: RuntimeContext,
    state: State,
  ) => Promise<ActionOutputs[A]>;
};

type CreateState<C extends JsonObject, State> = (
  config: C,
  services: RuntimeContext<C>,
) => Promise<State>;

export type ApplicationDefinition<
  C extends JsonObject = JsonObject,
  State = void,
> = Pick<
  OperationDefinition,
  'id' | 'description' | 'configSchema' | 'implementationDigest'
> & {
  actions: ApplicationActions<State>;
  dispose?(state: State): Promise<void>;
} & ([State] extends [void]
    ? { create?: CreateState<C, State> }
    : { create: CreateState<C, State> });

/** Dispatch one binding's actions with its own state and lifetime. */
export function applicationOperation<State>(
  actions: ApplicationActions<State>,
  state: State,
  dispose?: (state: State) => Promise<void>,
): Operation<ApplicationInput, ApplicationOutput> {
  return {
    async execute<A extends Action>(
      input: ActionInputs[A] & { action: A },
      context: RuntimeContext,
    ) {
      context.signal?.throwIfAborted();
      if (!Object.hasOwn(actions, input.action))
        throw new Error(
          `Unsupported application action ${String(input.action)}`,
        );
      const result = await actions[input.action](input, context, state);
      if (result?.action !== input.action)
        throw new Error('Application returned wrong action');
      return result;
    },
    async dispose() {
      await dispose?.(state);
    },
  };
}

export const applicationContract = defineContract({
  id: 'contract.application',
  input_schema: {
    oneOf: [
      {
        additionalProperties: false,
        properties: {
          action: { const: 'initialize' },
        },
        required: ['action'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          action: { const: 'validate' },
          artifactRef: { minLength: 1, type: 'string' },
          editConstraints: { type: 'object' },
          parentCandidateRef: { minLength: 1, type: 'string' },
        },
        required: ['action', 'parentCandidateRef', 'artifactRef'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          action: { const: 'commit' },
          editConstraints: { type: 'object' },
          editRef: { minLength: 1, type: 'string' },
          parentCandidateRef: { minLength: 1, type: 'string' },
        },
        required: ['action', 'parentCandidateRef', 'editRef'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          action: { const: 'acquire' },
          candidateRef: { minLength: 1, type: 'string' },
          capability: { minLength: 1, type: 'string' },
          instanceId: { minLength: 1, type: 'string' },
        },
        required: ['action', 'candidateRef', 'instanceId', 'capability'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          action: { const: 'release' },
          instanceId: { minLength: 1, type: 'string' },
        },
        required: ['action', 'instanceId'],
        type: 'object',
      },
    ],
  },
  output_schema: {
    oneOf: [
      {
        additionalProperties: false,
        properties: { action: { const: 'validate' } },
        required: ['action'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          action: { const: 'initialize' },
          capabilities: {
            items: { minLength: 1, type: 'string' },
            type: 'array',
          },
          initialCandidateRef: { minLength: 1, type: 'string' },
          target: { type: 'object' },
        },
        required: ['action', 'initialCandidateRef', 'target', 'capabilities'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          action: { const: 'commit' },
          candidateRef: { minLength: 1, type: 'string' },
          diffRef: { type: ['string', 'null'] },
          status: { enum: ['created', 'no-change'] },
        },
        required: ['action', 'status', 'candidateRef', 'diffRef'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          action: { const: 'acquire' },
          execution: { type: 'object' },
          instanceId: { minLength: 1, type: 'string' },
        },
        required: ['action', 'instanceId', 'execution'],
        type: 'object',
      },
      {
        additionalProperties: false,
        properties: {
          action: { const: 'release' },
          instanceId: { minLength: 1, type: 'string' },
          status: { const: 'released' },
        },
        required: ['action', 'instanceId', 'status'],
        type: 'object',
      },
    ],
  },
});
