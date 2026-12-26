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

import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import { compareFilePaths } from '../../shared/paths.js';
import { digest, object, string } from '../../shared/json.js';
import type { OperatorCase } from '../shared/operator-task.js';
import type { SdkOperatorResult } from './result.js';
import type { PreparedOperatorCase } from './kernel-input.js';

type ProfileAssessment = {
  ref: string;
  hotspots?: JsonObject;
  conditions: JsonObject;
  sourceBundleDigest: string;
  comparisonKey: string;
};

export function fixedConditions(
  run: JsonObject,
  prepared: Pick<PreparedOperatorCase, 'format' | 'sourceInventory'>,
): JsonObject & { fixedFiles: { path: string; sha256: string }[] } {
  const files = object(run.source).files;
  if (!Array.isArray(files)) throw new Error('Missing SDK source files');
  const inventory = prepared.sourceInventory;
  const mutable = inventory.mutablePaths.map(
    (path) => `data/candidate/${path}`,
  );
  return {
    format: prepared.format,
    sdkIdentity: run.identity ?? null,
    pluginVersions: run.pluginVersions ?? null,
    fixedFiles: files
      .map((value) => {
        const file = object(value);
        return { path: string(file.path), sha256: string(file.sha256) };
      })
      .filter(
        (file) => file.path !== 'manifest.json' && !mutable.includes(file.path),
      )
      .sort(compareFilePaths),
    candidateLayout: {
      entryFile: inventory.entryFile,
      files: inventory.files.map((file) => file.path).sort(),
      mutablePaths: [...inventory.mutablePaths].sort(),
    },
  };
}

export async function readProfileAssessment(
  ref: string,
  candidateRef: string,
  identity: {
    taskDigest: string;
    sdkBuildDigest: string;
    adapterDigest: string;
    selection: OperatorCase[];
  },
  context: RuntimeContext,
): Promise<ProfileAssessment[]> {
  const measurement = await context.readMeasurement(ref);
  if (
    measurement.experimentId !== context.experimentId ||
    measurement.candidateRef !== candidateRef ||
    measurement.status !== 'succeeded' ||
    measurement.coverage !== 'complete' ||
    object(object(object(measurement.metrics).candidateValid).value).value !== 1
  )
    throw new Error(
      'Diagnostic assessment must be valid and belong to this candidate and experiment',
    );
  const conditions = object(
    await context.artifacts.readJson(
      string(object(measurement.conditions).artifactRef),
    ),
  );
  const provenance = object(
    await context.artifacts.readJson(
      string(object(measurement.provenance).artifactRef),
    ),
  );
  if (
    conditions.taskDigest !== identity.taskDigest ||
    conditions.sdkBuildDigest !== identity.sdkBuildDigest ||
    conditions.adapterDigest !== identity.adapterDigest ||
    provenance.cleanup !== 'confirmed'
  )
    throw new Error(
      'Diagnostic assessment task, build or cleanup identity mismatch',
    );
  const group = object(conditions.evaluation);
  const evaluations = Array.isArray(group.cases)
    ? group.cases.map((c) => object(object(c).evaluation))
    : [group];
  if (evaluations.length !== identity.selection.length)
    throw new Error('Diagnostic assessment case coverage mismatch');
  const items =
    group.format === 'ascendc'
      ? object(await context.artifacts.readJson(string(measurement.itemsRef)))
          .items
      : null;
  const assessments: ProfileAssessment[] = [];
  for (const [index, evaluation] of evaluations.entries()) {
    const selected = identity.selection[index]!;
    if (evaluation.operation === 'profile')
      throw new Error('Diagnostic cannot certify another diagnostic');
    if (
      object(evaluation.contract).caseId !== selected.id ||
      digest(object(evaluation.protocol).seeds) !== digest([selected.seed])
    )
      throw new Error('Diagnostic assessment case or seed mismatch');
    let hotspots: JsonObject | undefined;
    if (evaluation.format === 'ascendc') {
      if (!Array.isArray(items) || object(items[index]).id !== selected.id)
        throw new Error('Diagnostic assessment item identity mismatch');
      const details = object(object(items[index]).details);
      hotspots = object(
        object(await context.artifacts.readJson(string(details.artifactRef)))
          .hotspots,
        'assessment hotspots',
      );
    }
    assessments.push({
      ref,
      ...(hotspots && { hotspots }),
      conditions: evaluation,
      sourceBundleDigest: string(provenance.sourceBundleDigest),
      comparisonKey: string(measurement.comparisonKey),
    });
  }
  return assessments;
}

export function profileConditions(
  result: SdkOperatorResult,
  assessment: ProfileAssessment,
): JsonObject {
  if (
    digest(result.conditions?.pluginVersions) !==
      digest(assessment.conditions.pluginVersions) ||
    digest(result.conditions?.sdkIdentity) !==
      digest(assessment.conditions.sdkIdentity)
  )
    throw new Error('Diagnostic SDK identity differs from its assessment');
  const assessedEnvironment = object(assessment.conditions.environment);
  const replay = object(object(result.profile?.metadata ?? {}).replay ?? {});
  if (
    result.profile?.status === 'completed' &&
    digest(replay.environment) !== digest(assessedEnvironment)
  )
    throw new Error('Diagnostic environment differs from its assessment');
  return {
    ...result.conditions,
    operation: 'profile',
    assessmentMeasurementRef: assessment.ref,
    assessmentComparisonKey: assessment.comparisonKey,
    environment: assessedEnvironment,
  };
}
