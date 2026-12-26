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

import { editsSource } from './source-scope.js';
import { installation } from './native/registry.js';
import { resourceScope } from './resource-scope.js';
import { resolveSolverResources } from 'arsi-evaluator';
import type { JsonObject } from '../../contracts/json.js';
import { object, string, strings, unknownKeys } from '../../shared/json.js';

export interface HarnessInputs {
  name: string;
  path?: string;
  sourceDirectory?: string;
  program?: string;
  sourceCommit?: string;
  resourceCommits?: Record<string, string>;
  skill?: { pattern: string; standalone?: boolean };
}

function editsProjectResources(app: JsonObject) {
  const entries = object(object(app.target ?? {}).schema ?? {}).entries;
  return (
    Array.isArray(entries) &&
    entries.some((entry) => {
      const path = object(entry).path;
      return (
        typeof path === 'string' &&
        (path === 'resources' || path.startsWith('resources/'))
      );
    })
  );
}

export async function bindHarnessInputs(
  app: JsonObject,
  inputs: HarnessInputs,
  needsResources = !inputs.sourceDirectory || editsProjectResources(app),
) {
  const { name, sourceDirectory, resourceCommits, sourceCommit } = inputs;
  // Some Solvers require a packaged host even for the first authored resource.
  const path =
    inputs.path ??
    (needsResources && installation(name).profile?.includeDefaults
      ? (await resolveSolverResources(name, {}, '.', {})).path
      : undefined);
  app.harness ??= name;
  if (sourceDirectory) {
    app.root ??= 'project';
    if (app.root === 'resources')
      throw new Error('Use a project root for source inputs');
    app.baseline = { directory: sourceDirectory };
    if (path) app.resources = path;
  } else if (path) app.baseline = { directory: path };
  const commits = {
    ...resourceCommits,
    ...(sourceCommit ? { 'runtime.repository': sourceCommit } : {}),
  };
  if (Object.keys(commits).length) app.resourceCommits = commits;
  return path;
}

export async function planHarnessTarget(
  optimization: JsonObject,
  inputs: HarnessInputs,
) {
  const { name, sourceDirectory, program, skill: role } = inputs;
  unknownKeys(
    optimization,
    [
      'discovery',
      'editable',
      'harnessEvidence',
      'evidenceFocus',
      'protected',
      'goal',
      'source',
      'constraints',
      'strategy',
      'research',
    ],
    'optimization',
  );
  const selected = Array.isArray(optimization.editable)
    ? undefined
    : object(optimization.editable, 'editable');
  if (!selected && optimization.protected !== undefined)
    throw new Error('Named protected resources require a named editable scope');
  const roles = selected ? [] : strings(optimization.editable, 'editable');
  if (
    !selected &&
    (!roles.length ||
      roles.some((role) => !['skill', 'source'].includes(role)) ||
      new Set(roles).size !== roles.length)
  )
    throw new Error(
      'optimization.editable must select skill, source, or both exactly once',
    );
  const editSource = selected
    ? selected.source === true
    : roles.includes('source');
  if (!editSource && optimization.source !== undefined)
    throw new Error(
      'Select source in optimization.editable before setting optimization.source',
    );
  const filesMode = !!selected || editSource;
  const skills = roles.includes('skill');
  if ((skills || selected?.skills !== undefined) && !role?.standalone)
    throw new Error('Solver does not allow native skills');
  if (
    optimization.strategy !== undefined &&
    (optimization.strategy !== 'test-source' || !editSource)
  )
    throw new Error('test-source requires editable source');
  if (editSource && program)
    throw new Error('Source editing requires a directory, not an executable');
  const project = sourceDirectory !== undefined;
  if (editSource && !project)
    throw new Error('Source editing requires runtime.path');
  const app: JsonObject = {};
  const path = await bindHarnessInputs(
    app,
    inputs,
    skills || Object.keys(selected ?? {}).some((key) => key !== 'source'),
  );
  const constraints = object(optimization.constraints ?? {}, 'constraints');
  unknownKeys(
    constraints,
    ['maxChangedFiles', 'maxChangedBytes'],
    'constraints',
  );
  for (const v of Object.values(constraints))
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0)
      throw new Error('Expected a positive change budget');
  const { entries, protectedPaths, fieldScope, removals, grants } = selected
    ? await resourceScope(
        name,
        path,
        project,
        selected,
        object(optimization.protected ?? {}),
      )
    : {
        entries: [] as JsonObject[],
        protectedPaths: [] as string[],
        fieldScope: {},
        grants: undefined,
        removals: {},
      };
  if (Object.keys(removals).length) app.registrationRemovals = removals;
  if (grants) app.resourceOperations = grants;
  if (Object.keys(fieldScope).length) app.fieldScope = fieldScope;
  if (selected && !editSource && !entries.length)
    throw new Error('Select at least one editable resource');
  if (editSource) {
    const source = object(optimization.source, 'optimization.source');
    unknownKeys(source, ['include', 'changes', 'protected'], 'source');
    const include = strings(source.include);
    const protectedGlobs = strings(source.protected ?? []);
    if (
      !include.length ||
      [...include, ...protectedGlobs].some(
        (glob) =>
          !glob ||
          glob.startsWith('/') ||
          glob.includes('\\') ||
          glob.split('/').includes('..'),
      )
    )
      throw new Error('Source patterns must be relative to runtime.path');
    entries.push({
      path: 'source',
      kind: 'directory',
      description: 'Editable Harness source',
      include,
      changes: strings(source.changes ?? ['modify']),
    });
    protectedPaths.push(
      ...[
        '**/.git/**',
        '**/.env',
        '**/.env.*',
        '**/auth.json',
        '**/node_modules/**',
        ...protectedGlobs,
      ].map((glob) => 'source/' + glob),
    );
  }
  if (skills && role) {
    const [root, ...pattern] = role.pattern.split('/');
    entries.push({
      path: (project ? 'resources/' : '') + string(root),
      kind: 'directory',
      description: 'Native Markdown skill',
      include: [pattern.join('/')],
      changes: ['create', 'modify'],
      content: { minBytes: 1, maxBytes: 65536 },
    });
  }

  const id = editSource ? 'native-source' : 'native-skill';
  const config: JsonObject = {
    ...app,
    harness: name,
    target: {
      schema: {
        schemaVersion: 'rsi.target/v1',
        id,
        entries,
        protected: protectedPaths,
        constraints: {
          maxChangedFiles: filesMode ? 8 : 1,
          maxChangedBytes: filesMode ? 262144 : 65536,
          ...constraints,
        },
      },
    },
  };
  if (project)
    config.editSource = editsSource(
      entries.map((entry) => ({ path: string(entry.path) })),
    );
  return { id, config, filesMode };
}
