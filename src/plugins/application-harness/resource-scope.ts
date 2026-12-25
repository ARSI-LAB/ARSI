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

import { settingPermissions, expandSwitches } from './native/permissions.js';
import { installation } from './native/registry.js';
import { activation as readActivation } from './activation.js';
import { operations } from './operations.js';
import { lstat, readFile } from 'node:fs/promises';
import { validateFields } from './field-validation.js';
import { join } from 'node:path';
import { solverResourceFormat } from 'arsi-evaluator';
import type { JsonObject } from '../../contracts/json.js';
import { object, string, strings, unknownKeys } from '../../shared/json.js';

// Select existing literal paths. A directory grants creation only below that directory.
async function locate(
  root: string | undefined,
  relative: string,
  create = false,
) {
  let path = root ?? '';
  let missing = !root;
  const parts = relative.split('/');
  for (const part of parts) {
    if (
      !/^[a-zA-Z0-9_.@+-]+$/.test(part) ||
      part === '.' ||
      part === '..' ||
      part.endsWith('.')
    )
      throw new Error('Expected a literal relative resource path');
    path = join(path, part);
    if (missing) continue;
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (!info && create) {
      missing = true;
      continue;
    }
    if (!info || info.isSymbolicLink() || (info.isFile() && info.nlink !== 1))
      throw new Error('Missing selected resource or link ' + relative);
    if (info.isFile() && path === join(root!, relative)) return 'file';
    if (!info.isDirectory())
      throw new Error('Invalid selected resource ' + relative);
  }
  return missing ? 'absent' : 'directory';
}

export async function resourceScope(
  name: string,
  root: string | undefined,
  project: boolean,
  editable: JsonObject,
  locked: JsonObject,
) {
  const caps = installation(name);
  const scope = caps.profile?.registrationScope;
  if (root) {
    const stat = await lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error('Expected an unlinked resource directory');
  }
  const expanded = await expandSwitches(name, root, editable);
  const { removals } = expanded;
  editable = expanded.editable;
  const grants: Record<string, string[]> = {};
  let explicit = false;
  const fieldScope: JsonObject = {};
  const activation: Record<string, string[]> = {};
  let states: Record<string, boolean> | undefined;
  let cleanup = false;
  const entries: JsonObject[] = [];
  const protectedPaths: string[] = [];
  const seen = new Set<string>();
  for (const [group, allowed] of [
    [editable, true],
    [locked, false],
  ] as const) {
    unknownKeys(
      group,
      [...caps.resources, ...(allowed ? ['source'] : [])],
      'resource selectors',
    );
    for (const [role, values] of Object.entries(group)) {
      if (role === 'source') {
        if (values !== true)
          throw new Error('Use source: true with optimization.source');
        continue;
      }

      const single = ['nativeConfig', 'mcpServers', 'instructions'].includes(
        role,
      );
      caps.profile?.checkRole?.(role);
      const restricted = role === 'nativeConfig' && values !== true && allowed;
      if (role === 'nativeConfig' && values !== true && !restricted)
        throw new Error('Expected nativeConfig: true');
      const items =
        role === 'nativeConfig'
          ? [restricted ? { ...object(values), name: 'config' } : 'config']
          : values;
      if (!Array.isArray(items) || !items.length)
        throw new Error('Empty selector ' + role);
      for (const item of items) {
        const selector: JsonObject =
          typeof item === 'string' ? { name: item } : object(item, role);
        unknownKeys(
          selector,
          [
            'name',
            ...(single ? [] : ['include']),
            ...(allowed ? ['fields', 'operations'] : []),
            ...(allowed && !single ? ['changes'] : []),
          ],
          role,
        );
        if (restricted) unknownKeys(object(values), ['fields'], 'nativeConfig');
        const id = string(selector.name, role);
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id))
          throw new Error('Expected a literal resource name');
        if (role === 'instructions' && !caps.instructions?.includes(id))
          throw new Error('Unsupported instruction file ' + id);
        const { path: base, id: key } =
          role === 'nativeConfig'
            ? { path: caps.nativeConfig!, id: role }
            : solverResourceFormat.resourceLocation(name, role + '/' + id);
        const ops =
          selector.operations === undefined
            ? undefined
            : operations(selector.operations);
        if (ops && selector.changes !== undefined)
          throw new Error('Use operations or changes, not both');
        if (ops) explicit = true;
        const directions: string[] =
          ops?.filter(
            (action) => action === 'enable' || action === 'disable',
          ) ?? [];
        if (
          root &&
          ops?.includes('delete') &&
          selector.include === undefined &&
          caps.activation.includes(role)
        ) {
          if (!states) {
            states =
              (await locate(root, 'activation.json', true)) === 'file'
                ? readActivation(
                    await readFile(join(root, 'activation.json'), 'base64'),
                  )
                : {};
          }
          if (states[key] === true) {
            directions.push('delete');
            cleanup = true;
          }
        }
        if (directions.length && !scope?.roles.includes(role)) {
          activation[key] = directions;
        }
        const edits = ops?.filter((op) => !['enable', 'disable'].includes(op));
        const creating = edits?.includes('create') ?? false;
        const baseKind = await locate(root, base, creating);
        if (baseKind === 'absent' && !creating)
          throw new Error('Missing resources for ' + role);
        if (baseKind !== 'absent' && (baseKind === 'file') !== single)
          throw new Error('Unexpected resource kind ' + base);
        if (allowed && role !== 'nativeConfig') {
          if (Object.hasOwn(grants, key) && (ops || explicit))
            throw new Error('Duplicate resource operations for ' + key);
          grants[key] =
            ops ??
            (selector.changes
              ? strings(selector.changes)
              : single
                ? ['modify']
                : ['modify', 'create']);
        }
        if (
          edits &&
          !edits.length &&
          (selector.include !== undefined || selector.fields !== undefined)
        )
          throw new Error('A switch alone cannot authorize content');
        const paths =
          selector.include === undefined
            ? [base]
            : strings(selector.include, 'include').map((p) => base + '/' + p);
        if (!paths.length) throw new Error('Empty resource include');
        for (const relative of paths) {
          const found = await locate(root, relative, creating);
          const kind =
            found === 'absent'
              ? single || relative !== base
                ? 'file'
                : 'directory'
              : found;
          const path = (project ? 'resources/' : '') + relative;
          if (restricted || selector.fields !== undefined) {
            if (
              paths.length !== 1 ||
              kind !== 'file' ||
              selector.changes !== undefined ||
              found === 'absent' ||
              (edits && (edits.length !== 1 || edits[0] !== 'modify'))
            )
              throw new Error(
                'Field selection requires one existing file and only permits modification',
              );
            const fields = object(selector.fields, 'fields');
            validateFields(
              relative,
              fields,
              await readFile(join(root!, relative), 'utf8'),
            );
            fieldScope[path] = fields;
          }
          const key = path.toLowerCase();
          if (
            [...seen].some(
              (prev) =>
                prev === key ||
                prev.startsWith(key + '/') ||
                key.startsWith(prev + '/'),
            )
          )
            throw new Error(
              'Duplicate or conflicting resource selector ' + path,
            );
          seen.add(key);
          if (!allowed) {
            protectedPaths.push(path);
            if (kind === 'directory') protectedPaths.push(path + '/**');
          } else if (!edits || edits.length)
            entries.push({
              path,
              kind,
              ...(role === 'plugins' &&
              kind === 'directory' &&
              relative === base
                ? {
                    include: [
                      '**/*',
                      ...caps.manifests.filter((v) => v.startsWith('.')),
                    ],
                  }
                : {}),
              description:
                (found === 'absent'
                  ? 'Author a new local resource. Do not download or copy external resources. '
                  : 'Editable ') +
                role +
                ' ' +
                id +
                (fieldScope[path]
                  ? ' (only these fields and constraints: ' +
                    JSON.stringify(fieldScope[path]) +
                    ')'
                  : ''),
              changes:
                edits ??
                (selector.changes === undefined
                  ? kind === 'file'
                    ? ['modify']
                    : ['modify', 'create']
                  : strings(selector.changes)),
            });
        }
      }
    }
  }
  if (Object.keys(activation).length) {
    entries.push({
      path: (project ? 'resources/' : '') + 'activation.json',
      kind: 'file',
      description:
        'Resource activation. Return the full JSON object mapping each selected resource ID to a boolean. true enables and false disables. Omitted IDs default to enabled. Preserve unrelated values. Allowed directions: ' +
        JSON.stringify(activation) +
        (cleanup
          ? ' For delete, remove only the enabled entry of a fully deleted resource. Delete the file if empty.'
          : ''),
      changes: cleanup ? ['create', 'modify', 'delete'] : ['create', 'modify'],
    });
  }
  if (explicit && editable.nativeConfig === true)
    throw new Error(
      'Combine operations with explicit nativeConfig.fields only',
    );
  if (explicit && caps.nativeConfig) {
    const path = (project ? 'resources/' : '') + caps.nativeConfig;
    const fields = fieldScope[path];
    if (scope)
      scope.authorize(path, fields, entries, protectedPaths, removals, grants);
    else if (root && fields)
      settingPermissions(
        name,
        object(fields),
        grants,
        await readFile(join(root, caps.nativeConfig), 'utf8'),
      );
  }
  return {
    entries,
    protectedPaths,
    fieldScope,
    removals,
    grants: explicit ? grants : undefined,
  };
}
