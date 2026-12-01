import type { JsonObject, JsonSchema } from '../../../contracts/index.js';
import { digest, object } from '../../../shared/json.js';
import { validateShape } from '../../../shared/schema.js';

export type AgentOutputNormalization = {
  rule: 'wrap-single-proposal';
  sourceKeys: string[];
  sourceDigest: string;
};

export type NormalizedAgentOutput = {
  output: JsonObject;
  normalization?: AgentOutputNormalization;
};

/**
 * Repair only output shapes whose intent is unambiguous from the requested
 * Schema. Ambiguous or incomplete edits still go through the normal retry path.
 */
export function normalizeAgentOutput(
  output: unknown,
  schema: JsonSchema,
): NormalizedAgentOutput {
  if (schema === false || typeof schema !== 'object' || schema === null)
    return { output: object(output) };

  const value = object(output);
  const proposalItems = singleProposalItems(schema);
  if (
    proposalItems === null ||
    Object.hasOwn(value, 'proposals') ||
    !Array.isArray(value.edits) ||
    typeof value.reason !== 'string' ||
    Object.keys(value).sort().join('\0') !== 'edits\0reason'
  )
    return { output: value };

  try {
    const plan = object(structuredClone(value));
    validateShape(proposalItems, plan, 'Agent proposal');
    const normalized = { proposals: [plan] };
    validateShape(schema, normalized, 'Agent output');
    return {
      output: normalized,
      normalization: {
        rule: 'wrap-single-proposal',
        sourceKeys: Object.keys(value).sort(),
        sourceDigest: digest(value),
      },
    };
  } catch {
    return { output: value };
  }
}

function singleProposalItems(schema: JsonObject): JsonSchema | null {
  if (
    !Array.isArray(schema.required) ||
    !schema.required.includes('proposals') ||
    schema.properties === null ||
    typeof schema.properties !== 'object' ||
    Array.isArray(schema.properties)
  )
    return null;
  const proposals = schema.properties.proposals;
  if (
    proposals === null ||
    typeof proposals !== 'object' ||
    Array.isArray(proposals) ||
    proposals.type !== 'array' ||
    proposals.items === undefined ||
    proposals.items === null ||
    typeof proposals.items !== 'object' ||
    Array.isArray(proposals.items)
  )
    return null;
  if (typeof proposals.maxItems === 'number' && proposals.maxItems < 1)
    return null;
  return proposals.items;
}
