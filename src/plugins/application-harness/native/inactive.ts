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

import { inspectContent } from './capture.js';
import { managedByCli } from './command-switch.js';
import { activation } from '../activation.js';
import { entries, readData } from './files.js';
import { type DirectoryHome, nativePath, singleResource } from './inventory.js';
import { history, type Change } from './transaction.js';
import { type ResourceFile, safePart, resourceLocation } from './format.js';
import { installation } from './registry.js';
import { authorize, permits, type DeliverySelection } from './operations.js';

type Tree = Map<string, ResourceFile>;
type Stored = ResourceFile & { mode?: number };
export type Direction = 'enable' | 'disable';
type Switch = { id: string; path: string; field: string[]; value: boolean };

function base(target: DirectoryHome) {
  return [history, 'inactive', safePart(target.solver), target.scope].join('/');
}
export function inactivePath(target: DirectoryHome, id: string) {
  const [group, name, ...rest] = id.split('/');
  if (
    !group ||
    !name ||
    rest.length ||
    !/^[a-zA-Z0-9][\w.-]*$/u.test(name) ||
    !installation(target.solver).activation.includes(group)
  )
    throw new TypeError('Invalid inactive resource ID');
  if (group === 'mcpServers') {
    if (!installation(target.solver).homeFiles.servers)
      throw new TypeError('No native registration adapter for ' + id);
  } else if (!singleResource(target.solver, id)) nativePath(target.solver, id);
  return base(target) + '/' + safePart(group) + '/' + safePart(name) + '.json';
}

export async function inactiveIds(target: DirectoryHome) {
  const ids: string[] = [];
  for (const dir of await entries(target, base(target))) {
    if (!dir.isDirectory()) continue;
    for (const entry of await entries(target, base(target) + '/' + dir.name)) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const id = dir.name + '/' + entry.name.slice(0, -5);
      inactivePath(target, id);
      ids.push(id);
    }
  }
  return ids.sort();
}

function matches(target: DirectoryHome, id: string, path: string) {
  const single = singleResource(target.solver, id);
  if (single) return path === single.snapshot;
  const location = resourceLocation(target.solver, id);
  return location.directory
    ? path.startsWith(location.path + '/')
    : path === location.path;
}

export function unpack(
  target: DirectoryHome,
  id: string,
  bytes: Buffer,
): Stored[] {
  const files = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(files) || !files.length)
    throw new TypeError('Empty inactive resource');
  for (const item of files) {
    if (
      typeof item?.path !== 'string' ||
      !matches(target, id, item.path) ||
      typeof item.data !== 'string' ||
      Buffer.from(item.data, 'base64').toString('base64') !== item.data ||
      typeof item.executable !== 'boolean' ||
      (item.mode !== undefined &&
        (!Number.isInteger(item.mode) || item.mode < 0 || item.mode > 0o777))
    )
      throw new TypeError('Invalid inactive resource');
    inspectContent(item);
  }
  return files;
}

function pack(files: Stored[]) {
  return Buffer.from(
    JSON.stringify(
      files.map(({ path, data, executable, mode }) => ({
        path,
        data,
        executable,
        mode,
      })),
    ),
  ).toString('base64');
}
export async function archived(target: DirectoryHome, id: string) {
  const data = await readData(target, inactivePath(target, id));
  if (!data) throw new TypeError('Missing inactive resource ' + id);
  return unpack(target, id, data.bytes);
}

async function withModes(
  target: DirectoryHome,
  id: string,
  files: ResourceFile[],
  prior: Stored[],
) {
  const single = singleResource(target.solver, id);
  const result: Stored[] = [];
  for (const file of files) {
    const mode = prior.find((other) => other.path === file.path)?.mode;
    const location = id.startsWith('mcpServers/')
      ? undefined
      : (single?.native ??
        nativePath(target.solver, id) + file.path.slice(id.length));
    const current =
      mode === undefined && location
        ? await readData(target, location)
        : undefined;
    result.push({
      ...file,
      ...(mode !== undefined || current ? { mode: mode ?? current!.mode } : {}),
    });
  }
  return result;
}

// A parked file remains in the editable inventory, outside all loader search paths.
// Resource contents have their own permissions independent of visibility.
export async function projectSwitches(
  target: DirectoryHome,
  before: Tree,
  after: Tree,
  input: DeliverySelection,
  known: Set<string>,
  installed = new Map<string, Switch>(),
) {
  const a = activation(before.get('activation.json')?.data),
    b = activation(after.get('activation.json')?.data);
  const seen = new Set<string>();
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const identity = id.toLowerCase();
    if (seen.has(identity))
      throw new TypeError('Ambiguous resource activation');
    seen.add(identity);
  }
  before.delete('activation.json');
  after.delete('activation.json');
  const requests: Change[] = [];
  const directions = new Map<string, Direction>();
  const modes = new Map<string, number>();
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    known.add(id);
    if (input.only && !input.only.includes(id)) continue;
    const off = a[id] === false,
      nextOff = b[id] === false;
    const direction = off === nextOff ? undefined : off ? 'enable' : 'disable';
    if (direction && !permits(input, id, direction))
      throw new TypeError(
        'Unauthorized native operation ' + direction + ': ' + id,
      );
    if (managedByCli(target.solver, id)) {
      if (direction) {
        if (input.only?.length !== 1 || input.only[0] !== id)
          throw new TypeError(
            'Select one CLI-managed plugin with --only ' + id,
          );
        requests.push({
          id,
          path: nativePath(target.solver, id),
          command: true,
          field: ['enabled'],
          switch: direction,
          before: String(!off),
          after: String(!nextOff),
        });
      }
      continue;
    }
    const field = installed.get(id);
    if (
      direction &&
      field &&
      (![...before.keys()].some((path) => matches(target, id, path)) ||
        ![...after.keys()].some((path) => matches(target, id, path)))
    )
      throw new TypeError(
        'Switch existing resources separately from creation or removal: ' + id,
      );
    if (field) {
      if (direction)
        requests.push({
          id,
          path: field.path,
          field: field.field,
          before: JSON.stringify(!off),
          after: JSON.stringify(!nextOff),
          switch: direction,
          registry: true,
        });
      continue;
    }
    if (!off && !nextOff) continue;
    const path = inactivePath(target, id);
    if (
      installation(target.solver).profile?.registeredOnly?.includes(
        id.split('/')[0],
      )
    )
      throw new TypeError(
        'Use a supported installed plugin registration for ' + id,
      );
    const subset = (tree: Tree) =>
      [...tree.values()]
        .filter((file) => matches(target, id, file.path))
        .sort((x, y) => (x.path < y.path ? -1 : 1));
    const old = subset(before),
      next = subset(after);
    if (!old.length || !next.length)
      throw new TypeError(
        'Switch existing resources separately from creation or removal: ' + id,
      );
    for (const key of new Set([...old, ...next].map((file) => file.path))) {
      const prev = before.get(key),
        current = after.get(key);
      if (prev && current && prev.executable !== current.executable)
        throw new TypeError('Cannot change executable permission');
      if (prev?.data !== current?.data) {
        const change = {
          id,
          path: key,
          before: prev?.data ?? null,
          after: current?.data ?? null,
        };
        authorize(input, [change]);
        if (!input.operations)
          throw new TypeError('Explicit content permissions required');
      }
    }
    const actual = await readData(target, path);
    const stored = actual ? unpack(target, id, actual.bytes) : [];
    const prior = await withModes(target, id, old, stored);
    const future = await withModes(target, id, next, stored);
    for (const file of future)
      if (file.mode !== undefined) modes.set(file.path, file.mode);
    if (direction) directions.set(id, direction);
    if (off) for (const file of old) before.delete(file.path);
    if (nextOff) for (const file of next) after.delete(file.path);
    const from = off ? pack(prior) : null,
      to = nextOff ? pack(future) : null;
    if (from !== to)
      requests.push({
        id,
        path,
        before: from,
        after: to,
        archive: true,
        ...(direction ? { switch: direction } : {}),
      });
  }
  return { requests, directions, modes };
}
