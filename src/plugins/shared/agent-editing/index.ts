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
import {
  parseEditSnapshotItems,
  type EditSnapshotItem,
} from '../../../contracts/models/agent-edit-snapshot.js';
import { canonical, object, string, strings } from '../../../shared/json.js';
import {
  changedFilePaths,
  filesByPath,
} from '../../../shared/file-tree-diff.js';
import { prepareAgentProject, type AgentRole } from './project.js';
import { normalizeAgentFileTree } from './file-modes.js';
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
  if (typeof snapshot.text !== 'string')
    throw new Error(`Invalid Agent edit snapshot ${ref}`);
  return {
    ref,
    text: snapshot.text,
    items: parseEditSnapshotItems(snapshot.items),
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
      ...(config.evidenceMaxBytes === undefined
        ? {}
        : { maxBytes: config.evidenceMaxBytes }),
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
      ...(delivery?.inspectFiles || delivery?.development
        ? {
            tools: [
              ...(delivery.development?.tools ?? []),
              ...(delivery.inspectFiles
                ? Object.entries({
                    policy_inspect:
                      'Read the authorized Policy boundary and editable categories.',
                    policy_validate:
                      'Validate the current complete candidate without activating it.',
                    policy_diff:
                      'Preview changed files, skipped steps and the continuation of each active block.',
                  }).map(([name, description]) => ({
                    name,
                    description,
                    inputSchema: {
                      type: 'object',
                      properties: {},
                      additionalProperties: false,
                    },
                  }))
                : []),
            ],
          }
        : {}),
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

  const before = filesByPath(original);
  const constraints = object(input.editConstraints ?? {});
  const directories =
    context.validateResourceEdit?.directoryRootsFor?.(constraints) ?? [];
  const allowed =
    constraints.allowedPaths === undefined
      ? null
      : strings(constraints.allowedPaths);
  async function resourceEdits(artifactRef: string, signal: AbortSignal) {
    const afterTree = parseFileTree(
      await context.artifacts.readJson(artifactRef),
    );
    const normalizedTree = normalizeAgentFileTree(before, afterTree);
    const normalizedRef =
      canonical(normalizedTree) === canonical(afterTree)
        ? artifactRef
        : await context.artifacts.putJson(normalizedTree);
    const after = filesByPath(normalizedTree.files);
    signal.throwIfAborted();
    const edits: { path: string; content: string | null }[] = [];
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let bytes = 0;
    for (const path of changedFilePaths(before, after)) {
      if (path === 'context' || path.startsWith('context/'))
        throw new OperationRejectedError(
          'Cannot modify read-only context: ' + path,
        );
      if (
        allowed &&
        !allowed.some((pattern) => matchesGlob(path, pattern)) &&
        !directories.some((root) => path.startsWith(root + '/'))
      )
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
      const next = after.get(path);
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
    return { normalizedRef, edits };
  }

  let validated:
    | {
        sourceRef: string;
        normalizedRef: string;
        edits: Awaited<ReturnType<typeof resourceEdits>>['edits'];
      }
    | undefined;
  const snapshot = await requestFileEdit(
    config,
    input,
    ref,
    context,
    message,
    readOnly,
    roles,
    {
      ...(context.validateResourceEdit?.development
        ? { development: context.validateResourceEdit.development }
        : {}),
      ...(context.validateResourceEdit?.preview
        ? { inspectFiles: context.validateResourceEdit.preview }
        : {}),
      async validateFile(_path, artifactRef, signal) {
        const inspected = await resourceEdits(artifactRef, signal);
        await context.validateResourceEdit?.(inspected.normalizedRef);
        validated = { sourceRef: artifactRef, ...inspected };
      },
    },
  );
  const item = snapshot.items[0];
  if (!item) throw new Error('Missing resource edit snapshot item');
  if ('error' in item) throw new OperationRejectedError(item.error);

  context.signal.throwIfAborted();
  const inspected =
    validated?.sourceRef === item.artifactRef
      ? validated
      : await resourceEdits(item.artifactRef, context.signal);
  const { normalizedRef, edits } = inspected;

  const reason = item.reason || snapshot.text.trim();
  if (!edits.length)
    return {
      resourceRef: ref,
      changeRef: null,
      reason: reason || 'No resource files changed.',
    };
  const changeRef = await context.artifacts.putJson({
    before: ref,
    after: normalizedRef,
    edits,
  });
  return {
    resourceRef: normalizedRef,
    changeRef,
    reason: reason || 'Updated resource files.',
  };
}
