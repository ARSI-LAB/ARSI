import type { JsonObject } from '../json.js';

export interface EvidenceCall {
  record: JsonObject;
  input: JsonObject;
  output: JsonObject;
  frame: string;
  parent: string;
}

/** The Runtime scopes the receipts and reads artifacts. The summarizer verifies their provenance. */
export interface SummaryEvidence {
  matches(record: JsonObject): boolean;
  sourcesAllowed(
    authorized: readonly EvidenceCall[],
  ): (call: EvidenceCall) => boolean;
  matchesArtifact(call: EvidenceCall, value: JsonObject): boolean;
}
