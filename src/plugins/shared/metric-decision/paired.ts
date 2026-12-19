import type { JsonObject, RuntimeContext } from '../../../contracts/index.js';
import { recordSchema } from '../../../contracts/models/measurement.js';
import { digest, object, string } from '../../../shared/json.js';
import { validate } from '../../../shared/schema.js';

export const pairedScalarId = 'rsi.paired-scalar/v1';
const text = { type: 'string', minLength: 1 };
const samples = { type: 'array', minItems: 1, items: { type: 'number' } };
export const pairedScalarSchema = recordSchema({
  metric: text,
  measurementRef: text,
  candidateRef: text,
  controlSamples: samples,
  candidateSamples: samples,
});

function mean(samples: number[]): number {
  const value = samples.reduce((total, n) => total + n, 0) / samples.length;
  if (!Number.isFinite(value)) throw new Error('Invalid paired mean');
  return value;
}

/** The SDK and selector can reduce the same paired samples in different orders. */
export function matchesPairedMean(
  reported: unknown,
  computed: number,
): boolean {
  return (
    typeof reported === 'number' &&
    Math.abs(reported - computed) <= 1e-12 * Math.abs(computed)
  );
}

/** Use a paired scalar only for the exact control and metric measured together. */
export async function pairedBaseline(
  context: RuntimeContext,
  before: JsonObject,
  after: JsonObject,
  metric: string,
  itemId?: string,
): Promise<number | undefined> {
  if (before.ref === after.ref || !Array.isArray(after.extensions)) return;
  const matches = after.extensions
    .map((v) => object(v))
    .filter((v) => v.schemaId === pairedScalarId);
  if (!matches.length) return;
  const [extension] = matches;
  if (
    matches.length !== 1 ||
    !extension ||
    extension.schemaDigest !== digest(pairedScalarSchema)
  )
    throw new Error('Invalid paired scalar extension');
  const pair = object(
    await context.artifacts.readJson(string(extension.artifactRef)),
  );
  validate(pairedScalarSchema, pair, 'Paired scalar');
  if (pair.metric !== metric) return;
  // The pair identifies a complete measurement and carries no per-item samples.
  if (itemId !== undefined)
    throw new Error(
      'Paired timing requires measurement scope. Remove itemId from the selector.',
    );
  const control = pair.controlSamples as number[];
  const candidate = pair.candidateSamples as number[];
  if (
    pair.measurementRef !== before.ref ||
    pair.candidateRef !== before.candidateRef ||
    control.length !== candidate.length ||
    !matchesPairedMean(
      object(object(object(after.metrics)[metric]).value).value,
      mean(candidate),
    )
  )
    throw new Error('Paired timing does not match the decision measurements');
  return mean(control);
}
