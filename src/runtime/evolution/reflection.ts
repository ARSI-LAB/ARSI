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

import { consumers } from './plugin-bindings.js';
import { reflectionPermissions } from './reflection-permissions.js';
import { validateLiteralAnalyses } from './training-analysis.js';
import { pluginSnapshot, type PluginInstaller } from './plugin-revision.js';
import { PluginDraft, type PluginEnvironment } from './plugin-tools.js';
import { strategyChanges } from './strategy-diff.js';
import type { PreparedStrategy } from './strategy.js';
import { mkdir, mkdtemp, readFile, lstat, rm } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import {
  parseFileTree,
  OperationRejectedError,
  type Binding,
  type FileTreeFile,
  type FileTreeArtifact,
  type JsonObject,
  type JsonSchema,
  type JsonValue,
} from '../../contracts/index.js';
import { canonical, digest, object, string } from '../../shared/json.js';
import {
  applyParameterEdits,
  parameterPath,
  selectParameters,
  type SelectedParameters,
} from './parameters.js';
import { changedFilePaths } from '../../shared/file-tree-diff.js';
import { errorText, redactConfiguration } from '../../shared/errors.js';
import { validate } from '../../shared/schema.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { readArtifactFiles, safeId } from '../storage/index.js';
import { renameFileWithRetry } from '../storage/rename-file.js';
import { persistFact } from '../storage/persistence-error.js';
import type { RuntimeEvolutionResult } from './records.js';
import { validateSnapshotFile } from './snapshot-paths.js';
import {
  assignPointer,
  memberPath,
  parseCoveringRoots,
  pointerValue,
  resolveCoveringRoots,
  selectedResourceFields,
  type CoveringRoot,
  type EditableRoot,
  type ResourceMember,
} from './resources.js';
import {
  runEvolutionCycle,
  type CycleOptions,
  type EvolutionCycle,
} from './runner.js';
import { strategyRevisionRef, type StrategyEvolution } from './strategy.js';
import type { ReflectionConfig } from './validation.js';

export interface ReflectionOptions extends CycleOptions {
  checkDelivery?(output: JsonValue): Promise<void>;
  config: ReflectionConfig;
  strategy?: StrategyEvolution;
  plugins?: PluginEnvironment;
  installPlugins?: PluginInstaller;
  initialStrategy?(): JsonObject;
  bindingSchemas?: Readonly<Record<string, JsonSchema>>;
  reflectionRevisionRef: string | null;
  sourceResources?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  initialize(parents: JsonObject, reflectionRevisionRef: string): Promise<void>;
  save(
    changes: Record<string, Binding>,
    revisions: JsonObject,
    activationId: string,
    reflectionRevisionRef: string,
    assertScope: () => void,
  ): Promise<void>;
}

function covers(
  root: CoveringRoot,
  member: ResourceMember,
  path: string,
): boolean {
  const selected = memberPath(root, member);
  return (
    path === selected ||
    (member.kind === 'directory' && path.startsWith(selected + '/'))
  );
}

type ParameterFiles = Map<string, SelectedParameters & { binding: string }>;

function manifestFor(
  roots: CoveringRoot[],
  parameters: ParameterFiles,
): JsonObject {
  const manifest: JsonObject = {};
  for (const root of roots) {
    for (const member of root.members) {
      const path = memberPath(root, member);
      const key = member.kind === 'directory' ? path + '/' : path;
      if (!Object.hasOwn(manifest, key))
        manifest[key] = {
          kind: member.kind,
          owners: root.members
            .filter((owner) => covers(root, owner, path))
            .map(({ binding, pointer }) => ({ binding, pointer })),
          changes:
            member.kind === 'directory' ? ['create', 'modify'] : ['modify'],
        };
    }
  }
  for (const [path, { binding, fields, scalarPaths }] of parameters)
    manifest[path] = {
      kind: 'parameters',
      owners: [{ binding }],
      fields,
      required: scalarPaths,
      changes: ['modify'],
    };
  return manifest;
}

function selectTargets(
  options: ReflectionOptions,
  bindings: string[],
): { entries: EditableRoot[]; parameters: ParameterFiles } {
  const entries: EditableRoot[] = [];
  const parameters: ParameterFiles = new Map();
  for (const key of bindings) {
    const { plugin, config } = options.bindings[key]!;
    const schema = options.getDefinition(plugin).configSchema;
    const {
      resources,
      parameters: rules,
      config: paths,
    } = options.config.targets[key]!;
    const fields = selectedResourceFields(schema, config, resources);
    for (const { pointer, kind, reference } of fields)
      entries.push({
        binding: key,
        pointer,
        kind,
        path: options.sourceResources?.[key]?.[pointer] ?? string(reference),
      });
    if (rules || paths)
      parameters.set(parameterPath(key), {
        binding: key,
        ...selectParameters(schema, config, rules ?? {}, paths),
      });
  }
  return { entries, parameters };
}

function selection(
  entries: readonly Pick<ResourceMember, 'binding' | 'pointer' | 'kind'>[],
): string {
  return canonical(
    entries
      .map(({ binding, pointer, kind }) => canonical([binding, pointer, kind]))
      .sort(),
  );
}

async function initialSnapshot(
  options: ReflectionOptions,
  bindings: string[],
  entries: EditableRoot[],
  parameters: ParameterFiles,
): Promise<JsonObject> {
  // Identity uses the original locations. Contents come from the locked (or restored) bindings.
  const roots = await resolveCoveringRoots(entries);
  const artifacts = options.context.artifacts;
  const files: FileTreeFile[] = [];
  for (const root of roots) {
    const owner = root.members.find((member) => member.relativePath === '')!;
    const source = string(
      pointerValue(options.bindings[owner.binding]!.config, owner.pointer),
    );
    if (root.kind === 'directory') {
      const tree = parseFileTree(
        await artifacts.readJson(await artifacts.capture(source)),
      );
      for (const file of tree.files)
        files.push({ ...file, path: root.artifactPath + '/' + file.path });
    } else {
      const stat = await lstat(source);
      if (!stat.isFile())
        throw new Error('Expected regular Reflection source file: ' + source);
      files.push({
        path: root.artifactPath,
        base64: (await readFile(source)).toString('base64'),
        mode: stat.mode & 0o777,
      });
    }
  }
  const mode = process.platform === 'win32' ? 0o666 : 0o644;
  for (const [path, { values }] of parameters)
    files.push({
      path,
      base64: Buffer.from(canonical(values)).toString('base64'),
      mode,
    });
  files.push({
    path: 'manifest.json',
    base64: Buffer.from(canonical(manifestFor(roots, parameters))).toString(
      'base64',
    ),
    mode,
  });
  const tree = { kind: 'file-tree', files };
  checkMembers(roots, parseFiles(tree));
  const resourceRef = await artifacts.putJson(tree);
  const experimentId = options.context.experimentId,
    policyScopeId = options.invocation.policyScopeId;
  const strategy = options.initialStrategy?.();
  const ref =
    'revision-' +
    digest({
      experimentId,
      policyScopeId,
      roots,
      ...(strategy ? { strategy } : {}),
      resourceRef,
      bindings: bindings.map((key) => options.bindings[key]),
    });
  const initial = {
    ref,
    parentRef: null,
    rootRef: ref,
    kind: 'initial',
    ...(strategy ? { strategy } : {}),
    experimentId,
    policyScopeId,
    bindings,
    sourceRoots: roots,
    ...(parameters.size ? { targetRules: options.config.targets } : {}),
    resourceRef,
  };
  await persistFact(options.context.facts, 'revisions', ref, initial);
  await options.initialize(
    Object.fromEntries(bindings.map((key) => [key, ref])),
    ref,
  );
  return initial;
}

async function activationIncludes(
  options: ReflectionOptions,
  record: JsonObject,
): Promise<boolean> {
  const committed = await optionalFact(
    options.context.facts,
    'activations',
    options.context.experimentId,
  );
  if (!committed) return false;
  async function includes(
    ref: JsonValue | undefined,
    expected: string,
  ): Promise<boolean> {
    const visited = new Set<string>();
    while (typeof ref === 'string' && !visited.has(ref)) {
      if (ref === expected) return true;
      visited.add(ref);
      ref = (await optionalFact(options.context.facts, 'revisions', ref))
        ?.parentRef;
    }
    return false;
  }
  if (typeof record.reflectionRevisionRef === 'string')
    return includes(
      committed.reflectionRevisionRef,
      record.reflectionRevisionRef,
    );
  // Older validated checkpoints linked one generated revision per binding.
  const changes = Object.entries(object(record.revisions));
  const active = object(committed.revisions);
  for (const [binding, expected] of changes)
    if (!(await includes(active[binding], string(expected)))) return false;
  return changes.length > 0;
}
function parentsMatch(options: ReflectionOptions, record: JsonObject): boolean {
  return (
    options.reflectionRevisionRef === record.parentRef &&
    Object.entries(object(record.parents)).every(
      ([key, ref]) => options.revisionRefs[key] === ref,
    )
  );
}

export async function reflect(
  options: ReflectionOptions,
): Promise<RuntimeEvolutionResult> {
  return runEvolutionCycle(options, 'reflection', {
    includes: (record) => activationIncludes(options, record),
    parentsMatch: (record) => parentsMatch(options, record),
    execute: (cycle) => reviseResources(options, cycle),
  });
}

function parseFiles(value: JsonValue): Map<string, FileTreeFile> {
  return new Map(parseFileTree(value).files.map((file) => [file.path, file]));
}
function checkMembers(
  roots: CoveringRoot[],
  files: Map<string, FileTreeFile>,
): void {
  for (const root of roots)
    for (const member of root.members) {
      const path = memberPath(root, member);
      if (member.kind === 'file' && !files.has(path))
        throw new OperationRejectedError(
          'Reflection delete denied: required file member ' + path,
        );
      if (member.kind === 'directory')
        for (
          let ancestor = path;
          ancestor !== '.';
          ancestor = posix.dirname(ancestor)
        )
          if (files.has(ancestor))
            throw new OperationRejectedError(
              `Reflection replaced directory member ${path} with a file at ${ancestor}`,
            );
    }
}
function byPath(a: FileTreeFile, b: FileTreeFile): number {
  return a.path.localeCompare(b.path);
}
function changedConfigs(
  options: ReflectionOptions,
  roots: CoveringRoot[],
  parameters: ParameterFiles,
  oldFiles: Map<string, FileTreeFile>,
  newFiles: Map<string, FileTreeFile>,
  rollback = false,
): Map<string, JsonObject> {
  const configs = new Map<string, JsonObject>();
  const draft = (key: string) =>
    configs.get(key) ?? structuredClone(options.bindings[key]!.config);
  checkMembers(roots, newFiles);
  for (const path of new Set([...oldFiles.keys(), ...newFiles.keys()])) {
    const before = oldFiles.get(path),
      after = newFiles.get(path);
    if (canonical(before ?? null) === canonical(after ?? null)) continue;
    const root = roots.find(
      (root) =>
        path === root.artifactPath ||
        (root.kind === 'directory' && path.startsWith(root.artifactPath + '/')),
    );
    const parameter = parameters.get(path);
    if (!root && !parameter)
      throw new OperationRejectedError(
        'Reflection edit outside authorized resource: ' + path,
      );
    if (!after && rollback && root?.kind === 'directory') {
      for (const member of root.members)
        if (covers(root, member, path))
          configs.set(member.binding, draft(member.binding));
      continue;
    }
    if (!after)
      throw new OperationRejectedError('Reflection delete denied: ' + path);
    if (root?.kind === 'directory')
      validateSnapshotFile(path.slice(root.artifactPath.length + 1));
    if ((after.mode & 0o111) !== 0 || (before && after.mode !== before.mode))
      throw new OperationRejectedError(
        'Reflection resource mode change denied: ' + path,
      );
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.from(after.base64, 'base64'),
      );
    } catch (cause) {
      throw new OperationRejectedError(
        'Invalid UTF-8 Reflection resource: ' + path,
        { cause },
      );
    }
    if (parameter) {
      const config = draft(parameter.binding);
      if (applyParameterEdits(content, parameter, config, parameter.binding))
        configs.set(parameter.binding, config);
    } else if (root) {
      for (const member of root.members)
        if (covers(root, member, path))
          configs.set(member.binding, draft(member.binding));
    }
  }
  return configs;
}

/** Publish only complete projection directories so interruption cannot strand a partial revision. */
async function materializeRevision(
  options: Pick<ReflectionOptions, 'context' | 'directory'>,
  ref: string,
  after: string,
  roots: CoveringRoot[],
): Promise<string> {
  const permanent = join(
    options.directory,
    'experiments',
    options.context.experimentId,
    'revisions',
    safeId(ref),
    'resources',
  );
  const destination = () =>
    lstat(permanent).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return null;
      throw error;
    });
  const exists = await destination();
  if (exists) {
    if (!exists.isDirectory())
      throw new Error('Invalid Reflection revision directory');
    const expected = parseFileTree(
      await options.context.artifacts.readJson(after),
    );
    const actual = await readArtifactFiles(permanent);
    if (
      canonical(actual.sort(byPath)) !== canonical(expected.files.sort(byPath))
    )
      throw new Error(
        'Reflection revision files differ from the committed snapshot: ' + ref,
      );
    for (const root of roots)
      for (const member of root.members)
        if (
          member.kind === 'directory' &&
          !(
            await lstat(join(permanent, memberPath(root, member)))
          ).isDirectory()
        )
          throw new Error('Missing Reflection revision directory');
    return permanent;
  }
  await mkdir(dirname(permanent), { recursive: true });
  const staging = await mkdtemp(join(dirname(permanent), '.projection-'));
  try {
    await options.context.artifacts.materialize(after, staging);
    // Empty selected directories are represented in the manifest, not in file-tree artifacts.
    for (const root of roots)
      for (const member of root.members)
        if (member.kind === 'directory')
          await mkdir(join(staging, memberPath(root, member)), {
            recursive: true,
          });
    await renameFileWithRetry(staging, permanent, async () => {
      // A destination that appeared while the staging directory was busy may
      // belong to another publisher. Never replace even an empty directory.
      if (await destination())
        throw new Error('Reflection revision destination changed: ' + ref);
      options.context.signal.throwIfAborted();
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return permanent;
}

// The active binding for an unchanged plugin can still refer to an older projection.
export async function restoreRevisionResources(
  options: Pick<ReflectionOptions, 'context' | 'directory'>,
  revisions: JsonObject,
  bindings: Readonly<Record<string, Binding>>,
): Promise<void> {
  for (const ref of new Set(Object.values(revisions))) {
    const revision = await options.context.facts.read('revisions', string(ref));
    if (
      revision.ref !== ref ||
      revision.experimentId !== options.context.experimentId
    )
      throw new Error('Invalid Reflection binding revision owner');
    if (revision.kind !== 'generated') continue;
    const roots = parseCoveringRoots(revision.sourceRoots);
    if (!roots.length) continue;
    const directory = await materializeRevision(
      options,
      string(ref),
      string(revision.resourceRef),
      roots,
    );
    for (const root of roots)
      for (const member of root.members)
        if (
          revisions[member.binding] === ref &&
          pointerValue(bindings[member.binding]!.config, member.pointer) !==
            join(directory, memberPath(root, member))
        )
          throw new Error(
            'Active Reflection binding does not match its revision: ' +
              member.binding,
          );
  }
}

async function reviseResources(
  options: ReflectionOptions,
  cycle: EvolutionCycle,
): Promise<RuntimeEvolutionResult> {
  const { prior, identity, assertScope, save, finish } = cycle;
  if (prior?.status === 'validated') {
    if (!(await activationIncludes(options, prior))) {
      assertScope();
      if (!parentsMatch(options, prior))
        throw new Error(
          'Reflection recovery conflicts with current active revisions',
        );
      const changes = Object.fromEntries(
        Object.entries(object(prior.bindings)).map(([key, value]) => {
          const binding = object(value);
          return [
            key,
            {
              ...options.bindings[key]!,
              plugin: string(binding.plugin),
              config: object(binding.config),
            },
          ];
        }),
      );
      const ref = string(prior.reflectionRevisionRef);
      const savedRevision = await options.context.facts.read('revisions', ref);
      await options.installPlugins?.(
        object(object(savedRevision.transition ?? {}).plugins ?? {}),
      );
      await restoreRevisionResources(options, object(prior.revisions), changes);
      const prepared =
        options.strategy &&
        options.strategy.prepareSaved(
          await options.context.facts.read('revisions', ref),
        );
      if (prepared?.change.finalOutput !== undefined)
        await options.checkDelivery?.(prepared.change.finalOutput);
      await options.save(
        changes,
        object(prior.revisions),
        identity,
        string(prior.reflectionRevisionRef),
        assertScope,
      );
      if (prepared)
        options.strategy!.schedule(
          ref,
          prepared.change.record,
          prepared.triggers,
          prepared.change,
        );
    }
    return finish('activated', prior);
  }
  const bindings = Object.keys(options.config.targets).sort();
  if (!bindings.length && !options.strategy)
    return finish('skipped', { reason: 'no editable configuration' });
  const collected = await cycle.evidence();
  const existingHead = options.reflectionRevisionRef;
  let parent = existingHead
    ? await options.context.facts.read('revisions', existingHead)
    : null;
  const { entries, parameters } = selectTargets(options, bindings);
  const targetRules = parameters.size ? options.config.targets : null;
  let roots = parent ? parseCoveringRoots(parent.sourceRoots) : [];
  if (
    !parent ||
    canonical(parent.targetRules ?? null) !== canonical(targetRules) ||
    selection(roots.flatMap((root) => root.members)) !== selection(entries)
  ) {
    parent = await initialSnapshot(options, bindings, entries, parameters);
    roots = parseCoveringRoots(parent.sourceRoots);
  }
  const parentRef = string(parent.ref),
    before = string(parent.resourceRef);
  const parents: JsonObject = Object.fromEntries(
    bindings.map((key) => [
      key,
      existingHead === parentRef
        ? string(options.revisionRefs[key])
        : parentRef,
    ]),
  );
  assertScope();
  if (!collected.callCount)
    return finish('skipped', {
      parents,
      reason: 'no usable observations in this evidence window',
    });
  const artifacts = options.context.artifacts;
  const oldFiles = parseFiles(await artifacts.readJson(before));
  const history = new Map<string, JsonObject>();
  if (options.strategy) {
    let previous = parent.parentRef;
    while (typeof previous === 'string') {
      if (history.has(previous)) throw new Error('Cyclic Policy history');
      const item = await options.context.facts.read('revisions', previous);
      if (
        item.experimentId !== options.context.experimentId ||
        item.rootRef !== parent.rootRef ||
        item.ref !== previous
      )
        throw new Error('Invalid historical Policy owner');
      history.set(previous, item);
      previous = item.parentRef;
    }
  }
  const workspace = options.strategy?.workspace(parent, history, collected.ref);
  const development =
    workspace && options.plugins
      ? new PluginDraft({
          ...options.plugins,
          journal: options.context,
          parentPlugins: object(object(parent?.transition ?? {}).plugins ?? {}),
          readSource: async (ref: string) => artifacts.readJson(ref),
          id: workspace.id,
          bindings: {
            ...options.bindings,
            ...(options.bindings._memory
              ? { memory: options.bindings._memory }
              : {}),
          },
          contractFor: (name) =>
            options.getDefinition(
              options.bindings[name === 'memory' ? '_memory' : name]!.plugin,
            ).contract,
        })
      : undefined;
  const editableRef = workspace
    ? await artifacts.putJson({
        kind: 'file-tree',
        files: [...oldFiles.values(), ...workspace.files],
      })
    : before;
  const evolutionPermissions = reflectionPermissions(
    development?.permissions() ?? null,
    manifestFor(roots, parameters),
    workspace ? options.config.strategy : undefined,
    !!workspace && history.size > 0,
  );
  const input: JsonObject = {
    ...(workspace ? { draftId: workspace.id } : {}),
    goal: options.config.policyGuide
      ? options.config.goal +
        '\n\nRead the online Reflection instructions in candidate/policy/typescript-policy.md. Edit candidate/policy/policy.ts directly when warranted. JSON flow instructions apply only to YAML.'
      : options.config.goal,
    parentRevisionRefs: parents,
    resourceRef: editableRef,
    evidenceRefs: collected.ref ? [collected.ref] : [],
    editConstraints: {
      evolutionPermissions,
      allowedPaths: [
        ...roots.map((root) =>
          root.kind === 'file'
            ? root.artifactPath
            : root.artifactPath + '/**/*',
        ),
        ...parameters.keys(),
        ...(workspace?.allowed ?? []),
        ...(development ? ['plugins/**/*'] : []),
      ],
    },
  };
  if (prior?.status === 'prepared') {
    if (
      canonical(prior.parents) !== canonical(parents) ||
      prior.parentRef !== parentRef ||
      prior.resourceRef !== before ||
      canonical(prior.input) !== canonical(input)
    )
      throw new Error('Prepared Reflection input changed before recovery');
  } else
    await save('prepared', {
      parents,
      parentRef,
      resourceRef: before,
      input,
      ...(workspace ? { boundary: options.strategy!.progress.boundary } : {}),
      callIds: collected.callIds,
      evidenceViewRef: collected.ref,
    });
  assertScope();
  async function readChanges(artifactRef: string, tree?: FileTreeArtifact) {
    const files = parseFiles(tree ?? (await artifacts.readJson(artifactRef)));
    const pluginChanges = development
      ? await development.capture(
          { kind: 'file-tree', files: [...files.values()] },
          options.context.signal,
        )
      : [];
    if (development)
      for (const path of files.keys())
        if (path.startsWith('plugins/')) files.delete(path);
    let prepared: PreparedStrategy | undefined;
    try {
      prepared = workspace?.check(
        files,
        pluginSnapshot(parent!, pluginChanges),
      );
      if (prepared?.changed && !prepared.rollback)
        await validateLiteralAnalyses(
          options.context,
          object(prepared.change.record.body),
          object(object(parent!.strategy).body),
          collected.ref,
        );
    } catch (cause) {
      throw new OperationRejectedError(
        'Invalid Policy draft: ' + errorText(cause),
        { cause },
      );
    }
    if (prepared && development) {
      await development.graph(
        pluginChanges,
        'final',
        consumers(object(prepared.change.record.body)),
        object(prepared.change.record.plugins ?? {}),
      );
      const staged = Object.values(
        object(prepared.change.record.plugins ?? {}),
      );
      if (
        staged.filter((v) => object(v).action === 'add').length >
        options.plugins!.runtime.maxAddedBindings
      )
        throw new Error('maxAddedBindings exceeded');
      for (const c of pluginChanges) {
        const schema = options.bindingSchemas?.[c.binding];
        if (schema !== undefined)
          validate(
            schema,
            { plugin: c.plugin, config: structuredClone(c.config) },
            'revised plugin ' + c.binding,
          );
      }
    }
    if (prepared?.change.finalOutput !== undefined)
      await options.checkDelivery?.(prepared.change.finalOutput);
    for (const file of workspace?.files ?? []) files.delete(file.path);
    let configs = changedConfigs(options, roots, parameters, oldFiles, files);
    let after = artifactRef;
    if (prepared?.rollback) {
      if (
        pluginChanges.length ||
        configs.size ||
        canonical([...files.values()].sort(byPath)) !==
          canonical([...oldFiles.values()].sort(byPath))
      )
        throw new Error('Rollback cannot include resource edits');
      after = string(prepared.rollback.resourceRef);
      configs = changedConfigs(
        options,
        roots,
        parameters,
        oldFiles,
        parseFiles(await artifacts.readJson(after)),
        true,
      );
    } else if (workspace && !tree) {
      after = await artifacts.putJson({
        kind: 'file-tree',
        files: [...files.values()].sort(byPath),
      });
    }
    for (const [name, config] of configs) {
      const schema = options.bindingSchemas?.[name];
      if (schema !== undefined)
        validate(
          schema,
          {
            plugin: options.bindings[name]!.plugin,
            config: structuredClone(config),
          },
          'Revised binding ' + name,
        );
    }
    return { configs, after, prepared, pluginChanges };
  }
  function configChanges(configs: Map<string, JsonObject>): JsonObject[] {
    const edits: JsonObject[] = [];
    for (const {
      binding,
      values,
      fields,
      configSchema,
    } of parameters.values()) {
      const config = configs.get(binding);
      if (!config) continue;
      const current = selectParameters(
        configSchema,
        config,
        {},
        Object.keys(fields),
      ).values;
      for (const pointer of Object.keys(fields)) {
        const before = values[pointer],
          after = current[pointer];
        if (before === undefined && after === undefined) continue;
        if (
          before !== undefined &&
          after !== undefined &&
          canonical(before) === canonical(after)
        )
          continue;
        edits.push({
          binding,
          pointer,
          ...(before === undefined ? {} : { before }),
          ...(after === undefined ? {} : { after }),
        });
      }
    }
    return edits;
  }
  const selectedConstraints = canonical(input.editConstraints);
  const directories = roots
    .filter((root) => root.kind === 'directory')
    .map((root) => root.artifactPath);
  const validateResourceEdit = Object.assign(
    async (artifactRef: string) => {
      await readChanges(artifactRef);
    },
    {
      ...(development ? { development } : {}),
      ...(workspace
        ? {
            async preview(
              name: string,
              tree: FileTreeArtifact,
              signal: AbortSignal,
            ): Promise<JsonObject> {
              assertScope();
              signal.throwIfAborted();
              if (name === 'policy_inspect')
                return {
                  parentRef,
                  boundary: options.strategy!.progress.boundary,
                  scopes: options.strategy!.progress.inspectScopes(),
                  allowedPaths: object(input.editConstraints).allowedPaths!,
                  evolutionPermissions: {
                    ...evolutionPermissions,
                    plugins: development?.permissions(tree) ?? null,
                  },
                  history: [...history.keys()],
                };
              if (name !== 'policy_validate' && name !== 'policy_diff')
                throw new Error('Unknown Policy query');
              try {
                const { prepared, configs, pluginChanges } = await readChanges(
                  before,
                  tree,
                );
                if (!prepared) throw new Error('Missing strategy preview');
                const pending = pluginChanges.map(
                  ({ binding, plugin, artifact }) => ({
                    binding,
                    plugin,
                    contract: artifact.metadata.contract.id,
                    digest: artifact.digest,
                  }),
                );
                if (name === 'policy_validate')
                  return {
                    valid: true,
                    ...(pending.length ? { pending } : {}),
                  };
                const prior = new Map(oldFiles);
                for (const item of workspace.files) prior.set(item.path, item);
                return {
                  valid: true,
                  ...(pending.length ? { pending } : {}),
                  changedFiles: [...changedFilePaths(prior, parseFiles(tree))],
                  changedBindings: [...configs.keys()],
                  strategyChanges: strategyChanges(
                    {
                      strategy: {
                        body: prepared.change.record.body!,
                        triggers: prepared.triggers,
                      },
                    },
                    parent ?? undefined,
                  ),
                  configChanges: configChanges(configs),
                  addedFields: Object.keys(
                    object(prepared.change.record.added),
                  ),
                  restoredFrom: prepared.rollback?.ref ?? null,
                  scopes: continuationSummary(prepared),
                };
              } catch (error) {
                const redact = redactConfiguration(object(options.bindings));
                return { valid: false, reason: redact(errorText(error)) };
              }
            },
          }
        : {}),
      directoryRootsFor(constraints: JsonObject) {
        return canonical(constraints) === selectedConstraints
          ? directories
          : [];
      },
    },
  );
  const result = object(await cycle.invoke(input, validateResourceEdit));
  assertScope();
  const reason =
    typeof result.reason === 'string' ? result.reason : 'no resource changes';
  if (result.status === 'no-change')
    return finish('no-change', { parents, reason });
  if (result.status !== 'proposed')
    throw new Error('Invalid reflection proposal status');
  const proposal = object(result.proposal);
  if (proposal.draftId !== input.draftId)
    throw new Error(
      'Reflection draft does not match the current parent, evidence and boundary',
    );
  if (canonical(proposal.parentRevisionRefs) !== canonical(parents))
    throw new Error('Reflection parent revisions differ');
  const {
    configs,
    after,
    prepared: strategy,
    pluginChanges,
  } = await readChanges(string(proposal.resourceRef));
  const nextPlugins = object(strategy?.change.record.plugins ?? {});
  const priorPlugins = object(object(parent.transition ?? {}).plugins ?? {});
  const pluginsChanged = digest(nextPlugins) !== digest(priorPlugins);
  if (!configs.size && !strategy?.changed && !pluginsChanged)
    return finish('no-change', { parents, reason });
  const revision = strategy
    ? strategyRevisionRef(
        parentRef,
        after,
        identity,
        strategy.change.record,
        strategy.triggers,
      )
    : 'revision-' + digest({ parentRef, after, evolutionId: identity });
  const permanent = await materializeRevision(options, revision, after, roots);
  for (const root of roots)
    for (const member of root.members) {
      const config = configs.get(member.binding);
      if (config)
        assignPointer(
          config,
          member.pointer,
          join(permanent, memberPath(root, member)),
        );
    }
  const changedBindings = [...configs.keys()].sort();
  const changes: Record<string, Binding> = {};
  for (const key of changedBindings) {
    const binding = options.bindings[key]!;
    const config = configs.get(key)!;
    validate(
      options.getDefinition(binding.plugin).configSchema,
      config,
      'Revision config',
    );
    const bindingSchema = options.bindingSchemas?.[key];
    if (bindingSchema !== undefined)
      validate(
        bindingSchema,
        { plugin: binding.plugin, config: structuredClone(config) },
        'Revised binding ' + key,
      );
    changes[key] = { ...binding, config };
  }
  if (pluginsChanged) {
    if (!options.installPlugins)
      throw new Error('No authorized plugin installer');
    for (const change of pluginChanges)
      await artifacts.putJson(change.artifact);
    const staged = await options.installPlugins(nextPlugins);
    for (const [key, binding] of Object.entries(staged)) {
      if (digest(binding) === digest(options.bindings[key] ?? null)) continue;
      if (configs.has(key))
        throw new Error('Conflicting plugin and resource edits ' + key);
      changes[key] = binding;
      changedBindings.push(key);
    }
  }
  const generationReason =
    typeof result.reason === 'string'
      ? result.reason
      : 'resource changes proposed';
  await persistFact(options.context.facts, 'revisions', revision, {
    ref: revision,
    parentRef,
    rootRef: string(parent.rootRef),
    kind: 'generated',
    ...(strategy
      ? {
          strategy: {
            body: strategy.change.record.body!,
            triggers: strategy.triggers,
          },
          transition: strategy.change.record,
          continuation: continuationSummary(strategy),
          ...(strategy.rollback
            ? { restoredFrom: strategy.rollback.ref! }
            : {}),
        }
      : parent.strategy
        ? { strategy: parent.strategy }
        : {}),
    evidenceViewRef: collected.ref,
    experimentId: options.context.experimentId,
    policyScopeId: parent.policyScopeId!,
    generationPolicyScopeId: options.invocation.policyScopeId,
    bindings,
    changedBindings,
    configChanges: configChanges(configs),
    sourceRoots: roots,
    ...(targetRules ? { targetRules } : {}),
    resourceRef: after,
    evolutionId: identity,
    reason: generationReason,
    status: 'validated',
  });
  const revisions = Object.fromEntries(
    changedBindings.map((key) => [key, revision]),
  );
  const prepared: JsonObject = {
    parents,
    parentRef,
    resourceRef: after,
    bindings: object(changes),
    revisions,
    reflectionRevisionRef: revision,
    reason: generationReason,
    ...(strategy?.rollback ? { restoredFrom: strategy.rollback.ref! } : {}),
  };
  await save('validated', prepared);
  assertScope();
  await options.save(changes, revisions, identity, revision, assertScope);
  if (strategy)
    options.strategy!.schedule(
      revision,
      strategy.change.record,
      strategy.triggers,
      strategy.change,
    );
  return finish('activated', prepared);
}

function continuationSummary(prepared: PreparedStrategy): JsonObject[] {
  return prepared.change.stack.map(({ frame, block, next, active }) => ({
    path: frame.path,
    active: active?.id ?? null,
    nextStep: frame.control ?? block.steps[next]?.id ?? null,
    preserved: [...frame.visited],
    skipped: block.steps
      .slice(0, next)
      .filter((step) => !frame.visited.has(step.id) && step !== active)
      .map((step) => step.id),
  }));
}
