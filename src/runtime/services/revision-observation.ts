import type {
  ArtifactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { parseFileTree } from '../../contracts/models/file-tree.js';
import {
  canonical,
  digest,
  object,
  string,
  strings,
  unknownKeys,
} from '../../shared/json.js';
import {
  secretField,
  payloadSecrets,
  redactText,
} from '../../shared/secrets.js';
import { attemptKey, candidateLinks } from '../storage/history.js';
import { parameterPath } from '../evolution/parameters.js';
import { assignPointer, parseCoveringRoots } from '../evolution/resources.js';

function declarations(strategy: JsonObject): Map<string, JsonValue> {
  const body = object(strategy.body);
  const entries = new Map<string, JsonValue>();
  function block(steps: JsonValue | undefined, path: string): void {
    if (!Array.isArray(steps)) return;
    steps.forEach((raw, index) => {
      const {
        id,
        steps: children,
        then,
        else: otherwise,
        ...definition
      } = object(raw);
      const key = path + '/' + string(id);
      const branches: JsonObject = {};
      block(children, key);
      for (const [name, value] of Object.entries({ then, else: otherwise })) {
        if (!value) continue;
        const branch = object(value);
        if (branch.output !== undefined) branches[name] = branch.output;
        block(branch.steps, key + '/' + name);
      }
      entries.set(key, { index, ...definition, branches });
    });
  }
  block(body.steps, 'steps');
  entries.set('output', body.output!);
  for (const [name, schema] of Object.entries(
    object(object(body.state_schema).properties ?? {}),
  ))
    entries.set('state.' + name, {
      schema,
      initializer: object(body.state)[name] ?? null,
    });
  for (const [name, trigger] of Object.entries(object(strategy.triggers)))
    entries.set(name + ' trigger', trigger);
  return entries;
}

/** Show which declarations changed without passing raw inputs or State to the browser. */
export function strategyChanges(
  entry: JsonObject,
  parent?: JsonObject,
): JsonObject[] {
  if (!entry.strategy || !parent?.strategy) return [];
  const before = declarations(object(parent.strategy)),
    after = declarations(object(entry.strategy));
  const changes: JsonObject[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(path),
      b = after.get(path);
    if (a !== undefined && b !== undefined && canonical(a) === canonical(b))
      continue;
    const action =
      a === undefined ? 'added' : b === undefined ? 'removed' : 'changed';
    const changed = { path, action };
    changes.push(
      path.endsWith(' trigger') ||
        (path.startsWith('state.') && !secretField.test(path))
        ? {
            ...changed,
            before: a ? redactText(canonical(a), payloadSecrets(a)) : null,
            after: b ? redactText(canonical(b), payloadSecrets(b)) : null,
          }
        : changed,
    );
  }
  return changes;
}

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
