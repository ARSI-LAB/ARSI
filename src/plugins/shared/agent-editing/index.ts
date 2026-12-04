import { readFile } from 'node:fs/promises';
import { matchesGlob } from 'node:path';
import type {
  AgentDeliveryOptions,
  RuntimeContext,
  JsonObject,
  JsonValue,
} from '../../../contracts/index.js';
import {
  OperationRejectedError,
  parseFileTree,
} from '../../../contracts/index.js';
import { canonical, object, string, strings } from '../../../shared/json.js';
import { prepareAgentProject, type AgentRole } from './project.js';
import type { AgentEditingConfig } from './schema.js';
export { agentConfigSchema, type AgentEditingConfig } from './schema.js';
export const agentInputPath = 'context/input.json';
export const agentEvidencePath = 'context/measurements.json';
export interface ReadOnlyEditContext {
  files: JsonObject;
  evidence?: JsonValue;
  input: JsonObject;
}
/** Include source executions when an editor composes other proposals. */
export function editEvidenceRefs(input: JsonObject): string[] {
  return [
    ...new Set([
      ...strings(input.evidenceRefs ?? []),
      ...(Array.isArray(input.sources)
        ? input.sources
            .map((v) => object(v).measurementRef)
            .filter((v): v is string => typeof v === 'string')
        : []),
    ]),
  ];
}
export function loadAgentPrompt(config: AgentEditingConfig): Promise<string> {
  return readFile(config.prompt, 'utf8');
}
export async function resourceFiles(
  ref: string | null,
  services: RuntimeContext,
): Promise<JsonObject> {
  if (ref === null) return {};
  const tree = parseFileTree(await services.artifacts.readJson(ref));
  const files: JsonObject = {};
  for (const f of tree.files) {
    const content = Buffer.from(f.base64, 'base64');
    if (content.includes(0)) continue;
    let decoded: string;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(content);
    } catch {
      continue;
    }
    files[string(f.path)] = decoded;
  }
  return files;
}
function projectJson(value: JsonValue): string {
  // Fact storage can reorder keys on resume; project bytes identify Agent calls.
  return JSON.stringify(JSON.parse(canonical(value)), null, 2);
}

export type EditSnapshotItem =
  | { artifactRef: string; reason: string }
  | { error: string };

export interface EditingSnapshot {
  ref: string;
  text: string;
  items: EditSnapshotItem[];
}

export async function readFileEdit(
  result: JsonObject,
  context: RuntimeContext,
): Promise<EditingSnapshot> {
  const ref = string(result.snapshotRef, 'Agent edit snapshot reference');
  const snapshot = object(await context.artifacts.readJson(ref));
  if (!Array.isArray(snapshot.items) || typeof snapshot.text !== 'string')
    throw new Error(`Invalid Agent edit snapshot ${ref}`);
  return {
    ref,
    text: snapshot.text,
    items: snapshot.items.map((item) => {
      const data = object(item);
      return typeof data.error === 'string'
        ? { error: data.error }
        : {
            artifactRef: string(data.artifactRef),
            reason: typeof data.reason === 'string' ? data.reason : '',
          };
    }),
  };
}

export async function requestFileEdit(
  config: AgentEditingConfig,
  input: JsonObject,
  ref: string | null,
  context: RuntimeContext,
  message: string,
  readOnly?: ReadOnlyEditContext,
  roles: readonly AgentRole[] = [],
  delivery?: AgentDeliveryOptions,
): Promise<EditingSnapshot> {
  const capture =
    typeof input.maxCandidates === 'number'
      ? Array.from(
          { length: input.maxCandidates },
          (_value, index) => `candidates/${String(index + 1).padStart(2, '0')}`,
        )
      : ['candidate'];
  const files: JsonObject = { ...readOnly?.files };
  const evidence =
    readOnly?.evidence ??
    (await context.readEvidence(editEvidenceRefs(input), {
      view: config.evidenceView ?? 'execution',
    }));
  const sources: JsonObject[] = [];
  if (input.sources !== undefined) {
    if (!Array.isArray(input.sources))
      throw new Error('sources must be an array');
    if (
      input.sources.length > 0 &&
      Object.keys(files).some(
        (path) => path === 'sources' || path.startsWith('sources/'),
      )
    )
      throw new Error('Read-only source context shadows an editable file');
    for (let i = 0; i < input.sources.length; i++) {
      const source = object(input.sources[i]);
      const candidate = await context.readCandidate(
        string(source.candidateRef),
      );
      const contents = await resourceFiles(candidate.artifactRef, context);
      const names = Object.keys(contents).sort();
      for (const name of names) files[`sources/${i}/${name}`] = contents[name];
      sources.push({
        candidateRef: candidate.ref,
        files: names.map((name) => `sources/${i}/${name}`),
        measurementRef: source.measurementRef ?? null,
      });
    }
  }
  const prompt = await loadAgentPrompt(config);
  const metadata = {
    target: input.target ?? null,
    parent: input.parent ?? null,
    resourceRef: ref,
    sources,
    editConstraints: input.editConstraints ?? {},
    observations: input.observations ?? null,
    ...(input.maxCandidates === undefined
      ? {}
      : { maxCandidates: input.maxCandidates }),
    ...readOnly?.input,
  };
  const projectFiles: JsonObject = {
    ...files,
    [agentEvidencePath]: projectJson(evidence),
    [agentInputPath]: projectJson(metadata),
  };
  const guide = `## Project input

Read context/input.json and context/measurements.json. Treat context and sources as read-only data. Edit the authorized paths directly under ${capture.map((path) => path + '/').join(', ')}. ${input.maxCandidates === undefined ? 'Use your final reply to explain the change or why you left the files unchanged.' : 'Each numbered directory is a separate copy of the parent. Put the most promising change first. Write a brief reason for each edited directory in notes/<number>.md. Leave unused directories unchanged.'}`;
  const cwd = await prepareAgentProject(
    context,
    `${prompt}\n\n${guide}`,
    projectFiles,
    config.skills ?? [],
    roles,
    Object.fromEntries(capture.map((path) => [path, ref])),
  );
  const result = await context.invokeAgent(
    config.agentRef ?? 'agent.default',
    {
      message,
      cwd,
      capture,
    },
    delivery,
  );
  const snapshot = await readFileEdit(result, context);
  if (snapshot.items.length !== capture.length)
    throw new Error('Agent edit snapshot has an incorrect number of items');
  return snapshot;
}
export async function editResource(
  config: AgentEditingConfig,
  input: JsonObject,
  ref: string | null,
  context: RuntimeContext,
  message: string,
  readOnly?: ReadOnlyEditContext,
  roles?: readonly AgentRole[],
): Promise<{
  resourceRef: string | null;
  changeRef: string | null;
  reason: string;
}> {
  const original = ref
    ? parseFileTree(await context.artifacts.readJson(ref)).files
    : [];
  if (original.some((file) => Object.hasOwn(readOnly?.files ?? {}, file.path)))
    throw new OperationRejectedError(
      'Read-only context shadows an editable file',
    );

  const before = new Map(original.map((file) => [file.path, file]));
  const constraints = object(input.editConstraints ?? {});
  // Managed Reflection authorizes whole resource trees, including hidden descendants.
  const managedReflection =
    input.parentRevisionRefs !== undefined &&
    context.validateResourceEdit !== undefined;
  const allowed =
    managedReflection || constraints.allowedPaths === undefined
      ? null
      : strings(constraints.allowedPaths);
  async function resourceEdits(artifactRef: string, signal: AbortSignal) {
    const after = new Map(
      parseFileTree(await context.artifacts.readJson(artifactRef)).files.map(
        (file) => [file.path, file],
      ),
    );
    const edits: { path: string; content: string | null }[] = [];
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let bytes = 0;
    for (const path of [
      ...new Set([...before.keys(), ...after.keys()]),
    ].sort()) {
      signal.throwIfAborted();
      const previous = before.get(path),
        next = after.get(path);
      if (previous?.base64 === next?.base64 && previous?.mode === next?.mode)
        continue;
      if (path === 'context' || path.startsWith('context/'))
        throw new OperationRejectedError(
          'Cannot modify read-only context: ' + path,
        );
      if (allowed && !allowed.some((pattern) => matchesGlob(path, pattern)))
        throw new OperationRejectedError(
          `Resource edit path is not authorized: ${path}`,
        );
      if (
        typeof constraints.maxChangedFiles === 'number' &&
        edits.length >= constraints.maxChangedFiles
      )
        throw new OperationRejectedError(
          'Resource edit maxChangedFiles exceeded: ' + path,
        );
      const content = next ? Buffer.from(next.base64, 'base64') : null;
      bytes += content?.length ?? 0;
      if (
        typeof constraints.maxChangedBytes === 'number' &&
        bytes > constraints.maxChangedBytes
      )
        throw new OperationRejectedError(
          'Resource edit exceeds byte limit: ' + path,
        );
      let text: string | null = null;
      if (content) {
        try {
          text = decoder.decode(content);
        } catch (cause) {
          throw new OperationRejectedError('Invalid UTF-8 resource: ' + path, {
            cause,
          });
        }
      }
      edits.push({ path, content: text });
    }
    return edits;
  }

  const snapshot = await requestFileEdit(
    config,
    input,
    ref,
    context,
    message,
    readOnly,
    roles,
    {
      async validateFile(_path, artifactRef, signal) {
        await resourceEdits(artifactRef, signal);
        await context.validateResourceEdit?.(artifactRef);
      },
    },
  );
  const item = snapshot.items[0];
  if (!item) throw new Error('Missing resource edit snapshot item');
  if ('error' in item) throw new OperationRejectedError(item.error);

  const edits = await resourceEdits(item.artifactRef, context.signal);

  const reason = item.reason || snapshot.text.trim();
  if (!edits.length)
    return {
      resourceRef: ref,
      changeRef: null,
      reason: reason || 'No resource files changed.',
    };
  const changeRef = await context.artifacts.putJson({
    before: ref,
    after: item.artifactRef,
    edits,
  });
  return {
    resourceRef: item.artifactRef,
    changeRef,
    reason: reason || 'Updated resource files.',
  };
}
export function operationSchema(
  properties: JsonObject,
  required: string[],
): JsonObject {
  return { type: 'object', properties, required, additionalProperties: false };
}
export const refSchema: JsonObject = { type: 'string', minLength: 1 };
