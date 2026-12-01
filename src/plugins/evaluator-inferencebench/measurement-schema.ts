import { recordSchema } from '../../contracts/models/measurement.js';
import type { JsonObject } from '../../contracts/index.js';
import {
  nullable,
  integer,
  number,
  text,
  texts,
  sourceSchema,
  runSchema,
} from '../shared/evaluator-adapter/schemas/index.js';
export const inferenceProfileSchema = recordSchema({
  run: nullable(runSchema),
  source: nullable(sourceSchema),
  pointIds: texts,
  snapshotRef: nullable(text),
  reason: nullable(text),
});

const jsonData: JsonObject = {
  type: ['object', 'array', 'string', 'number', 'boolean', 'null'],
};

export const profilingEvidenceSchema = recordSchema({
  pointId: text,
  backend: nullable(text),
  preset: nullable(text),
  window: {
    type: 'object',
    additionalProperties: jsonData,
  },
  requestedDevices: jsonData,
  resolvedDevices: jsonData,
  aggregate: {
    type: 'object',
    additionalProperties: jsonData,
  },
  availability: jsonData,
  msprofAttempt: jsonData,
  artifactRef: nullable(text),
  snapshotDigest: nullable(text),
  archive: recordSchema({
    status: { enum: ['complete', 'partial', 'missing'] },
    files: integer,
    bytes: integer,
    elapsedMs: number,
    reason: nullable(text),
  }),
});
