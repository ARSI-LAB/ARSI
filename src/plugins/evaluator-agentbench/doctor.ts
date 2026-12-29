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

import { string } from '../../shared/json.js';
import { projectResources } from '../shared/harness-source.js';
import { join } from 'node:path';
import type {
  DoctorContext,
  DoctorRule,
  JsonValue,
  OperationDoctor,
} from '../../contracts/index.js';
import { plain } from '../shared/evaluator-adapter/data.js';
import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
import { sdkDoctorRules } from '../shared/evaluator-adapter/doctor.js';
import type { SdkDoctorRunner } from '../shared/evaluator-adapter/doctor-sdk.js';
import { prepareEvaluationConfig } from '../shared/evaluator-adapter/harness-config.js';

export function createAgentbenchDoctor(run?: SdkDoctorRunner): OperationDoctor {
  return (context) => {
    const baseline = plain(context.recipe.application.config.baseline);
    const instanceScope: DoctorRule[] =
      context.recipe.application.pluginId !== 'application.harness' &&
      typeof baseline.directory !== 'string' &&
      typeof baseline.artifactRef !== 'string'
        ? [
            {
              id: 'application-instance',
              reason:
                'The Application supplies its instance during execution; SDK doctor uses a temporary path without establishing instance readiness.',
            },
          ]
        : [];
    return [
      ...instanceScope,
      ...sdkDoctorRules(context, prepareAgentbenchConfig, run),
      {
        id: 'model-access',
        reason:
          'The installed Evaluator SDK doctor does not query model lists, so evaluation model availability is unchecked.',
      },
      {
        id: 'docker-disk-capacity',
        reason:
          'The installed Evaluator SDK doctor does not measure disk capacity, so evaluation storage sufficiency is unchecked.',
      },
    ];
  };
}

export const agentbenchDoctor = createAgentbenchDoctor();

function taskIds(value: JsonValue): string[] {
  if (Array.isArray(value)) return value.flatMap(taskIds);
  if (value !== null && typeof value === 'object')
    return Object.entries(value).flatMap(([key, entry]) =>
      /taskIds$/i.test(key) && Array.isArray(entry)
        ? entry.filter((item): item is string => typeof item === 'string')
        : taskIds(entry),
    );
  return [];
}

async function prepareHarnessDirectory(
  context: DoctorContext,
): Promise<string> {
  const baseline = plain(context.recipe.application.config.baseline);
  if (typeof baseline.directory === 'string') return baseline.directory;
  if (typeof baseline.artifactRef === 'string') {
    const directory = join(context.directory, 'baseline');
    await context.runtime.artifacts.materialize(
      baseline.artifactRef,
      directory,
    );
    return directory;
  }
  return context.directory;
}

async function prepareAgentbenchConfig(
  context: DoctorContext,
): Promise<SdkEvaluatorConfig> {
  if (
    ['application.files', 'application.inference', 'application.kernel'].includes(
      context.recipe.application.pluginId,
    )
  )
    throw new Error(
      'evaluator.agentbench requires an Application with the harness capability.',
    );
  const app = context.recipe.application.config;
  const directory = await prepareHarnessDirectory(context);
  const project = app.root === 'project';
  const combined =
    project && typeof plain(app.baseline).artifactRef === 'string';
  if (combined && app.resources)
    throw new Error('Project artifact already owns its resources');
  const root = project && !combined ? 'source' : (app.root ?? 'resources');
  const hasResources = combined
    ? !!(await projectResources(directory, context.signal))
    : root === 'resources' && !!app.baseline;
  const policy = context.recipe.policyConfig;
  const selected = Array.isArray(policy.unitIds)
    ? policy.unitIds.map((id) => string(id, 'unitIds'))
    : [...new Set(taskIds(policy))];
  return prepareEvaluationConfig(context.binding.config, {
    ...(project && typeof app.resources === 'string'
      ? { baselineResources: app.resources }
      : {}),
    taskIds: selected,
    execution: {
      directory,
      ...(app.harness ? { harness: app.harness } : {}),
      resourceDigest: hasResources ? 'pending' : null,
      root,
    },
    directory: context.directory,
  });
}
