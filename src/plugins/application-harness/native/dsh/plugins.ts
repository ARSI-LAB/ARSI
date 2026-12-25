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

import { realpath } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { object } from '../native-block.js';
import { maybeStat, readData } from '../files.js';
import type { DirectoryHome } from '../inventory.js';
import type { Change } from '../transaction.js';
import { isSeq } from 'yaml';
import { json, decoder } from '../registry-data.js';
import type { RegistrationFormat } from '../adapter.js';

const packageName = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/u;
const directory = /^[A-Za-z0-9][\w.-]*$/u;
type Table = Record<string, unknown>;

function names(list: unknown): string[] {
  if (
    !Array.isArray(list) ||
    list.some((name) => typeof name !== 'string' || !packageName.test(name)) ||
    new Set(list).size !== list.length
  )
    throw new TypeError('Ambiguous DSH profile bundle list');
  return list;
}

function profile(data: Table) {
  return object(data.dsh) && object(data.dsh.profile)
    ? data.dsh.profile
    : undefined;
}

// A local package is usable only when the profile, package manifest and
// installed dependency all identify the same directory. Never change pnpm state.
export async function dshRegistrations(
  target: DirectoryHome,
  data: Table,
  parse: (bytes: Buffer) => Table,
) {
  const result = new Map<
    string,
    { id: string; path: string; field: string[]; value: boolean }
  >();
  const active = profile(data)?.bundles;
  if (active === undefined || !object(data.dependencies)) return result;
  const bundles = names(active);
  for (const [name, spec] of Object.entries(data.dependencies)) {
    if (
      !packageName.test(name) ||
      typeof spec !== 'string' ||
      !spec.startsWith('link:')
    )
      continue;
    const path = resolve(target.home, spec.slice(5));
    const dir = basename(path);
    if (!directory.test(dir) || path !== join(target.home, 'plugins', dir))
      continue;
    const id = 'plugins/' + dir;
    const manifest = await readData(target, id + '/package.json');
    if (!manifest) continue;
    const meta = parse(manifest.bytes);
    if (
      meta.name !== name ||
      !object(meta.dsh) ||
      !object(meta.dsh.bundle) ||
      !meta.dsh.bundle.patch
    )
      continue;
    const modules = join(target.home, 'node_modules');
    if (!(await maybeStat(modules))?.isDirectory()) continue;
    if (
      name.startsWith('@') &&
      !(await maybeStat(join(modules, name.split('/')[0]!)))?.isDirectory()
    )
      continue;
    const link = join(modules, name);
    if (
      !(await maybeStat(link))?.isSymbolicLink() ||
      (await realpath(link)) !== path
    )
      continue;
    result.set(id, {
      id,
      path: 'package.json',
      field: ['dsh', 'profile', 'bundles', name],
      value: bundles.includes(name),
    });
  }
  return result;
}

export function dshState(data: Table, name: string) {
  return String(names(profile(data)?.bundles).includes(name));
}

export function editBundles(
  text: string,
  data: Table,
  range: readonly number[] | undefined,
  change: Change,
) {
  const owner = profile(data);
  if (!owner || !range) throw new TypeError('Missing DSH bundle list');
  const list = names(owner.bundles);
  const name = change.field![3]!;
  const before = text.slice(range[0], range[1]);
  const adding = change.after === 'true';
  const remaining = (items: string[]) => items.filter((item) => item !== name);
  // Save just the ordered package names. Restoring in a different order can
  // change the outcome of Cordis patches even if membership is unchanged.
  const after =
    change.restore ??
    JSON.stringify(adding ? [...list, name] : remaining(list));
  const next = names(JSON.parse(after));
  if (
    next.includes(name) !== adding ||
    !isDeepStrictEqual(remaining(list), remaining(next))
  )
    throw new TypeError('DSH profile order or dependencies changed');
  owner.bundles = next;
  change.restore = before;
  return text.slice(0, range[0]) + after + text.slice(range[1]);
}

export const bundles: RegistrationFormat = {
  list: (target, data) =>
    dshRegistrations(target, data, (bytes) => json(decoder.decode(bytes)).data),
  read: (row, data) => dshState(data, row.field[3]!),
  update(text, data, change) {
    const node = json(text).doc.getIn(change.field!.slice(0, 3), true);
    if (!isSeq(node)) throw new TypeError('Expected DSH bundle array');
    return editBundles(text, data, node.range ?? undefined, change);
  },
};
