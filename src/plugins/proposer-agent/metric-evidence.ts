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
import { environmentSummarySchema } from '../../contracts/models/measurement.js';
import { validate } from '../../shared/schema.js';
import { object, string } from '../../shared/json.js';
import { redactJsonSecrets, secretValues } from '../../shared/secrets.js';

/** Only public Measurement metrics/definitions; never copy private native result files. */
export async function metricEvidence(
  refs: readonly string[],
  context: RuntimeContext,
): Promise<JsonObject> {
  const definitions: JsonObject = {};
  const measurements: JsonObject[] = [];
  for (const ref of new Set(refs)) {
    const measurement = await context.readMeasurement(ref);
    const metrics = object(measurement.metrics ?? {});
    for (const raw of Object.values(metrics)) {
      const metric = object(raw);
      const definitionRef = string(metric.definitionRef);
      if (!definitions[definitionRef])
        definitions[definitionRef] =
          await context.artifacts.readJson(definitionRef);
    }
    const environments = [];
    for (const raw of Array.isArray(measurement.extensions)
      ? measurement.extensions
      : []) {
      const extension = object(raw);
      if (extension.schemaId !== 'measurement.environment-summary/v1') continue;
      const summary = await context.artifacts.readJson(
        string(extension.artifactRef),
      );
      validate(
        environmentSummarySchema,
        summary,
        'Measurement environment summary',
      );
      environments.push({ artifactRef: extension.artifactRef, summary });
    }
    measurements.push({
      measurementRef: ref,
      candidateRef: measurement.candidateRef ?? null,
      status: measurement.status ?? 'unknown',
      coverage: measurement.coverage ?? 'unknown',
      comparisonKey: measurement.comparisonKey ?? null,
      metrics,
      environments,
    });
  }
  return object(
    redactJsonSecrets(
      { measurements, metricDefinitions: definitions },
      secretValues(),
    ),
  );
}
