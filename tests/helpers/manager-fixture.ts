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

import { initializeEmptyApplication } from './application.js';
import { object } from '../../src/shared/json.js';
import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type {
  Binding,
  RuntimeContext,
  JsonObject,
  JsonValue,
  OperationDefinition,
  EventPipeline,
} from '../../src/contracts/index.js';
import { typedArtifact } from '../../src/contracts/models/measurement.js';
import {
  applicationContract,
  type ApplicationInput,
  type ApplicationOutput,
  type Operation,
  defineContract,
} from '../../src/contracts/index.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { Registry } from '../../src/runtime/registry/index.js';

type InstanceActions = {
  [A in Exclude<ApplicationInput['action'], 'initialize'>]?: (
    input: Extract<ApplicationInput, { action: A }>,
    context: RuntimeContext,
  ) => Promise<Extract<ApplicationOutput, { action: A }>>;
};

export function registerManagerApplication(
  registry: Registry,
  onInitialize?: (context: RuntimeContext) => Promise<void>,
  instanceActions?: InstanceActions,
): void {
  registry.registerOperation({
    id: 'test.application',
    configSchema: { type: 'object' },
    contract: applicationContract,
    async create(): Promise<Operation<ApplicationInput, ApplicationOutput>> {
      return {
        async execute(input, context) {
          if (input.action === 'initialize') {
            await onInitialize?.(context);
            return initializeEmptyApplication(input, context);
          }
          if (input.action === 'validate' && instanceActions?.validate)
            return instanceActions.validate(input, context);
          if (input.action === 'commit' && instanceActions?.commit)
            return instanceActions.commit(input, context);
          if (input.action === 'acquire' && instanceActions?.acquire)
            return instanceActions.acquire(input, context);
          if (input.action === 'release' && instanceActions?.release)
            return instanceActions.release(input, context);
          throw new Error('Unexpected Application action');
        },
        async dispose() {},
      };
    },
  });
}

export async function managerFixture(
  execute: (context: RuntimeContext) => Promise<JsonValue>,
  options: {
    config?: JsonObject;
    budget?: Record<string, number>;
    plugins?: OperationDefinition[];
    register?(registry: Registry): void;
    bindings?: Record<string, Binding>;
    context?: RuntimeContext;
    policy?: JsonObject;
    reflection?: boolean | { configFile: string };
    instanceActions?: InstanceActions;
    initialize?(context: RuntimeContext): Promise<void>;
    disposeDriver?(): Promise<void>;
    driverEvents?(
      events: EventPipeline,
      config: JsonObject,
      context: RuntimeContext,
    ): void;
  } = {},
): Promise<{
  manager: Manager;
  run(): Promise<JsonObject>;
  dispose(): Promise<void>;
}> {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'rsi-manager-service-'),
  );
  const registry = new Registry();
  const manager = new Manager({
    registry,
    rootDirectory: root,
    context: options.context,
  });
  try {
    registerManagerApplication(
      registry,
      options.initialize,
      options.instanceActions,
    );
    const driver: OperationDefinition = {
      id: 'test.driver',
      contract: defineContract({
        id: 'contract.test-driver',
        input_schema: { type: 'object' },
        output_schema: { type: 'object' },
      }),
      configSchema: { type: 'object' },
      async create(config, ctx) {
        options.driverEvents?.(ctx.event, config, ctx);
        return {
          execute: (_input, context) => execute(context),
          async dispose() {
            await options.disposeDriver?.();
          },
        };
      },
    };
    registry.registerOperation(driver);
    for (const plugin of options.plugins ?? [])
      registry.registerOperation(plugin);
    options.register?.(registry);
    const bindings = {
      driver: { plugin: driver.id, config: options.config ?? {} },
      ...options.bindings,
    };
    const requirements: JsonObject = {
      driver: { contract: driver.contract.id },
    };
    for (const [key, binding] of Object.entries(options.bindings ?? {})) {
      requirements[key] = {
        contract: registry.get(binding.plugin).contract.id,
      };
    }
    const { body, ...metadata } = options.policy ?? {};
    const declaration = {
      id: 'test.policy',
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      require: requirements,
      ...metadata,
      defaults: {
        memory: false,
        reflection: false,
        ...object(options.policy?.defaults ?? {}),
      },
    };
    await writeFile(
      join(root, 'policy.ts'),
      `export default {...${JSON.stringify(declaration)},async run(ctx){${body ?? 'return ctx.step("drive",()=>ctx.invoke("driver",{}))'}}}`,
    );
    registry.registerPolicy('test.policy', root);
    await writeFile(
      join(root, 'recipe.yaml'),
      stringify({
        schemaVersion: 'rsi.recipe/v1',
        watchdog: false,
        policyExecution: { trust: 'strategy' },
        ...(options.reflection !== undefined
          ? { reflection: options.reflection }
          : {}),
        id: 'test',
        application: { plugin: 'test.application', config: {} },
        policy: { id: 'test.policy', config: {}, input: {} },
        bindings,
        // Wall time is an experiment constraint, so only tests that need it opt in.
        budget: { operations: 20, ...options.budget },
      }),
    );
    return {
      manager,
      run: () => manager.run(join(root, 'recipe.yaml'), { id: 'test' }),
      async dispose() {
        await manager.dispose();
        await registry.dispose();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await manager.dispose();
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export async function measurementFixture(
  context: RuntimeContext,
): Promise<JsonObject> {
  const sourceRef = await context.artifacts.putJson({
    text: 'execution trace '.repeat(2000),
  });
  const privateArtifact = typedArtifact(
    'test.private/v1',
    { type: 'object' },
    await context.artifacts.putJson({ privateValue: 'owned by plugin' }),
  );
  const evidenceIndexRef = await context.artifacts.putJson({
    schemaVersion: 'rsi.measurement-evidence/v1',
    entries: [
      {
        id: 'trajectory',
        kind: 'trajectory',
        artifactRef: sourceRef,
        mediaType: 'application/json',
        sizeBytes: null,
        itemId: 'task',
        attemptId: null,
        access: 'execution',
        integrity: 'complete',
      },
    ],
  });
  const definitionRef = await context.artifacts.putJson({
    id: 'score',
    description: 'Test score',
    unit: 'ratio',
    valueKind: 'scalar',
    version: 1,
    aggregation: 'mean',
    mapping: 'test score',
  });
  const metrics = {
    score: {
      definitionRef,
      status: 'available',
      value: { kind: 'scalar', value: 0.75 },
      source: { artifactRef: sourceRef, pointer: '' },
    },
  };
  const itemsRef = await context.artifacts.putJson({
    schemaVersion: 'rsi.measurement-items/v1',
    items: [
      {
        id: 'task',
        subject: { kind: 'task', id: 'task', parameters: privateArtifact },
        status: 'succeeded',
        coverage: 'complete',
        comparisonKey: null,
        metrics,
        evaluation: null,
        evidenceIndexRef,
        details: privateArtifact,
      },
    ],
  });
  return {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'pending',
    experimentId: context.experimentId,
    callId: context.callId,
    candidateRef: 'candidate-test',
    evaluator: { pluginId: 'test.driver', implementationDigest: 'test' },
    startedAt: '2026-10-26T00:00:00Z',
    finishedAt: '2026-10-26T00:00:01Z',
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey: null,
    conditions: privateArtifact,
    provenance: privateArtifact,
    profile: privateArtifact,
    extensions: [privateArtifact],
    metrics,
    itemsRef,
    evidenceIndexRef,
    diagnosticsRef: null,
  };
}
