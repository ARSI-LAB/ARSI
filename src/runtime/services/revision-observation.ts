import type {
  ArtifactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { parseFileTree } from '../../contracts/models/file-tree.js';
import {
  digest,
  object,
  string,
  strings,
  unknownKeys,
} from '../../shared/json.js';
import { secretField } from '../../shared/secrets.js';
import { attemptKey, candidateLinks } from '../storage/history.js';
import { parameterPath } from '../evolution/parameters.js';
import { assignPointer, parseCoveringRoots } from '../evolution/resources.js';

export function executionTrace(call: JsonObject): JsonObject {
  const input = candidateLinks(call.input),
    output = call.outputLinks
      ? object(call.outputLinks)
      : candidateLinks(call.output);
  const ref = (value: JsonValue | undefined) =>
    typeof value === 'string' &&
    /^(candidate|measurement)-[0-9a-f]{32,64}$/.test(value)
      ? value
      : null;
  return {
    bindingId: string(call.bindingId),
    callId: string(call.callId),
    attemptId: attemptKey(call),
    path: call.path ?? null,
    status: call.status ?? 'unknown',
    revisionRef: call.revisionRef ?? null,
    delivered: call.revisionDelivered === true,
    used: strings(call.usedRevisionFields ?? []),
    inputCandidate: ref(input.candidateRef),
    outputCandidate: ref(output.candidateRef),
    measurement: ref(output.measurementRef),
    configDigest: call.bindingConfigDigest ?? null,
  };
}

/** Overlay a historical strategy only after checking the definition lock and experiment owner. */
export async function historicalSource(
  source: {
    policy: JsonObject;
    recipe: JsonObject;
    reflection: JsonValue | null;
    definitionDigest: string;
  },
  revision: JsonObject,
  artifacts: Pick<ArtifactStore, 'readJson'>,
): Promise<void> {
  const strategy = object(revision.strategy);
  const body = object(strategy.body);
  unknownKeys(
    body,
    ['steps', 'state', 'state_schema', 'output'],
    'Policy body',
  );
  source.policy = { ...source.policy, ...body };
  source.definitionDigest = digest([
    source.definitionDigest,
    revision.ref,
    strategy,
    revision.resourceRef,
  ]);
  if (source.reflection && object(strategy.triggers).reflection)
    source.reflection = {
      ...object(source.reflection),
      trigger: object(strategy.triggers).reflection!,
    };
  const bindings = object(source.recipe.bindings);
  const tree = parseFileTree(
    await artifacts.readJson(string(revision.resourceRef)),
  );
  for (const [name, raw] of Object.entries(
    object(revision.targetRules ?? {}),
  )) {
    const rules = object(raw);
    const fields = [
      ...Object.keys(object(rules.parameters ?? {})),
      ...strings(rules.config ?? []),
    ];
    if (!fields.length) continue;
    const file = tree.files.find((f) => f.path === parameterPath(name));
    if (!file) throw new Error('Missing configuration snapshot');
    const values = object(
      JSON.parse(Buffer.from(file.base64, 'base64').toString('utf8')),
    );
    for (const pointer of fields) {
      if (secretField.test(pointer)) continue;
      assignPointer(
        object(object(bindings[name]).config),
        pointer,
        values[pointer],
      );
    }
  }
  for (const root of parseCoveringRoots(revision.sourceRoots ?? []))
    for (const member of root.members)
      assignPointer(
        object(object(bindings[member.binding]).config),
        member.pointer,
        '[revision resource]',
      );
}
