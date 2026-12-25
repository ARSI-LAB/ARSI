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
import { managedByCli, pluginStates, switchPlugin } from './command-switch.js';
import {
  inactiveIds,
  inactivePath,
  projectSwitches,
  unpack,
} from './inactive.js';

import { registry, registryEditor } from './registrations.js';
import { createHash } from 'node:crypto';
import { collectFiles, resourceLocation, type ResourceFile } from './format.js';
import { checked } from './files.js';
import {
  compare,
  delivery,
  type DeliveryRequest,
  type Change,
} from './transaction.js';
import {
  locateNative,
  limitations,
  mappedDirectory,
  nativePath,
  singleResource,
  validateNativeRoot,
  type DirectoryHome,
  type NativeHomeTarget,
} from './inventory.js';
import { installedFields, nativeFields, fieldChanges } from './fields.js';
import { installation } from './registry.js';
export type ApplyNativeHomeOptions = DeliveryRequest<NativeHomeTarget>;

type Inventory = Map<string, ResourceFile>;

function matches(file?: ResourceFile, other?: ResourceFile) {
  return file?.data === other?.data && file?.executable === other?.executable;
}

function digest(files: Inventory) {
  const hash = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    const file = files.get(path)!;
    hash.update(JSON.stringify([path, file.data, file.executable]));
  }
  return hash.digest('hex');
}

async function prepare(
  target: DirectoryHome,
  requested: Change[],
  inputs?: { before: Inventory; after: Inventory },
  executable?: string,
) {
  const command = requested.find((change) => change.command);
  if (command) {
    const { id, path } = command;
    if (
      !executable ||
      requested.length !== 1 ||
      !managedByCli(target.solver, id) ||
      path !== nativePath(target.solver, id) ||
      JSON.stringify(command.field) !== '["enabled"]' ||
      !['true', 'false'].includes(command.after ?? '') ||
      command.before !== String(command.after !== 'true') ||
      command.switch !== (command.after === 'true' ? 'enable' : 'disable')
    )
      throw new TypeError(
        'A CLI switch requires --executable and a single unchanged local plugin',
      );
    const snapshot = async () =>
      digest(
        new Map(
          (await collectFiles(await checked(target, path))).map((file) => [
            id + '/' + file.path,
            file,
          ]),
        ),
      );
    const expected = inputs
      ? digest(
          new Map(
            [...inputs.before].filter(([key]) => key.startsWith(id + '/')),
          ),
        )
      : command.cacheDigest;
    const conflicts: string[] = [];
    if (!expected || (await snapshot()) !== expected)
      conflicts.push(id + ' (installed plugin changed)');
    const current = (await pluginStates(target, executable)).get(id);
    if (current === undefined)
      conflicts.push(id + ' (native state unavailable)');
    if (expected) command.cacheDigest = expected;
    return {
      plan: {
        files: [],
        changes: current === (command.after === 'true') ? [] : [command],
        conflicts,
      },
      limitations: [
        ...limitations(target),
        'The native CLI owns the plugin registry. Rollback restores activation, not registry timestamps.',
      ],
      effect: async () => {
        if ((await snapshot()) !== expected)
          throw new Error('Concurrent plugin change');
        await switchPlugin(target, executable, id, command.after === 'true');
      },
    };
  }
  const seen = new Set<string>();
  for (const item of requested) {
    if (item.field !== undefined) {
      if (!Array.isArray(item.field))
        throw new TypeError('Invalid native field');
      continue;
    }
    if (item.archive) {
      if (
        item.path !== inactivePath(target, item.id) ||
        seen.has(item.path.toLowerCase()) ||
        (item.mode !== undefined &&
          item.mode !== 0o600 &&
          process.platform !== 'win32')
      )
        throw new TypeError('Invalid inactive restore path or mode');
      seen.add(item.path.toLowerCase());
      for (const data of [item.before, item.after])
        if (data !== null) unpack(target, item.id, Buffer.from(data, 'base64'));
      continue;
    }
    const file = singleResource(target.solver, item.id);
    if (item.id.startsWith('plugins/'))
      await installation(target.solver).profile?.module?.validate(
        target,
        item,
        file?.native,
      );
    const prefix = file
      ? file.native
      : (await mappedDirectory(target, item.id)) + '/';
    if (
      typeof item.path !== 'string' ||
      (file ? item.path !== prefix : !item.path.startsWith(prefix)) ||
      seen.has(item.path.toLowerCase()) ||
      (item.mode !== undefined &&
        (!Number.isInteger(item.mode) || item.mode < 0 || item.mode > 0o777))
    )
      throw new TypeError('Invalid native restore path or mode');
    seen.add(item.path.toLowerCase());
    for (const content of [item.before, item.after]) {
      if (content === null) continue;
      if (
        typeof content !== 'string' ||
        Buffer.from(content, 'base64').toString('base64') !== content
      )
        throw new TypeError('Invalid native restore content');
      inspectContent({ path: item.path, data: content, executable: false });
    }
  }
  const switches = requested.filter((change) => change.registry);
  const settings = requested.filter(
    (change) => change.field && !change.registry,
  );
  const selector = switches.length
    ? await registryEditor(target, switches)
    : undefined;
  const editor = settings.length
    ? await nativeFields(target, settings)
    : undefined;
  const select = (field: string[]) =>
    switches.some((c) => c.field === field) ? selector! : editor!;
  const plan = await compare(target, requested, {
    read: (bytes, field) => select(field).read(bytes, field),
    update: (bytes, change) => select(change.field!).update(bytes, change),
    conflict: (bytes, field) => select(field).conflict(bytes, field),
  });
  // A create from a different baseline (or an undo of a delete) must not
  // shadow a parked resource. Only an explicit move consumes its archive.
  const parked = new Set(
    (await inactiveIds(target)).map((id) => id.toLowerCase()),
  );
  for (const id of new Set(
    requested
      .filter((c) => !c.archive && !c.switch && c.after !== null)
      .map((c) => c.id),
  )) {
    if (parked.has(id.toLowerCase()))
      plan.conflicts.push(id + ' (inactive resource exists)');
  }
  // A parked resource is one logical move. Per-file idempotence would let
  // a missing archive authorize creation, or a partial copy authorize loss.
  for (const { id } of requested.filter(
    (change) => change.archive && change.switch,
  )) {
    const total = requested.filter((change) => change.id === id);
    const pending = plan.changes.filter((change) => change.id === id);
    if (
      total.length < 2 ||
      (pending.length > 0 && pending.length !== total.length)
    )
      plan.conflicts.push(id + ' (incomplete native activation)');
  }
  for (const change of plan.changes) {
    if (!change.registry || !change.id.startsWith('mcpServers/')) continue;
    const server = (await installedFields(target)).get(change.id);
    const hash = (url: unknown) =>
      createHash('sha256').update(JSON.stringify(url)).digest('hex');
    const endpoint = (tree: Inventory) => {
      const data = tree.get(
        resourceLocation(target.solver, change.id).path,
      )?.data;
      return data
        ? JSON.parse(Buffer.from(data, 'base64').toString()).url
        : undefined;
    };
    const expected = inputs ? endpoint(inputs.before) : undefined;
    if (
      !server ||
      (inputs
        ? server.value !== expected && server.value !== endpoint(inputs.after)
        : hash(server.value) !== change.cacheDigest)
    ) {
      plan.conflicts.push(change.id + ' (MCP registration changed)');
      continue;
    }
    change.cacheDigest = hash(inputs ? endpoint(inputs.after) : server.value);
  }
  // Check every file in a changed package. Restoring instructions must never
  // silently reactivate a script that somebody replaced after delivery.
  for (const id of new Set(plan.changes.map((c) => c.id))) {
    if (
      id.startsWith('mcpServers/') ||
      singleResource(target.solver, id) ||
      plan.changes.every((c) => c.id !== id || (c.field && !c.registry))
    )
      continue;
    const dir = await mappedDirectory(target, id);
    const root = await checked(target, dir);
    const installed = await collectFiles(root, undefined, true).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' && error.path === root) return [];
        throw error;
      },
    );
    const current: Inventory = new Map(
      installed.map((file) => [id + '/' + file.path, file]),
    );
    const changes = plan.changes.filter((c) => c.id === id);
    if (inputs) {
      const { before, after } = inputs;
      for (const path of new Set([
        ...before.keys(),
        ...after.keys(),
        ...current.keys(),
      ])) {
        if (!path.startsWith(id + '/')) continue;
        if (
          !matches(current.get(path), before.get(path)) &&
          !matches(current.get(path), after.get(path))
        ) {
          plan.conflicts.push(id + ' (installed resource changed)');
          break;
        }
      }
    } else {
      const expected = digest(current);
      if (changes.some((c) => c.cacheDigest !== expected))
        plan.conflicts.push(id + ' (resource changed since delivery)');
    }
    for (const change of changes) {
      if (change.archive || change.field) continue;
      const path = id + change.path.slice(dir.length);
      if (change.after === null) current.delete(path);
      else
        current.set(path, {
          path,
          data: change.after,
          executable: process.platform !== 'win32' && !!change.executable,
        });
    }
    const result = digest(current);
    for (const change of changes) change.cacheDigest = result;
  }
  return { plan, limitations: limitations(target) };
}

async function differences(
  target: DirectoryHome,
  input: ApplyNativeHomeOptions,
) {
  const {
    homeDirectories: directories,
    nativeConfig,
    homeFiles,
  } = installation(target.solver);
  const load = async (root: string) => {
    const files = await collectFiles(root, undefined, true);
    if (files.length) await validateNativeRoot(target.solver, root);
    return new Map(files.map((file) => [file.path, file]));
  };
  const before = await load(input.baseline);
  const after = await load(input.candidate);
  const known = new Set<string>();
  const registryRows =
    before.has('activation.json') || after.has('activation.json')
      ? await registry(target)
      : undefined;
  const { requests, directions, modes } = await projectSwitches(
    target,
    before,
    after,
    input,
    known,
    registryRows,
  );
  requests.push(
    ...(await fieldChanges(target, before, after, known, input, directions)),
  );
  const instructions = new Map(
    homeFiles.instructions?.map((name) => {
      const location = resourceLocation(target.solver, 'instructions/' + name);
      return [location.path, location.id] as const;
    }),
  );
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const [group, name, ...parts] = path.split('/');
    const id = instructions.get(path) ?? group + '/' + name;
    const single = singleResource(target.solver, id);
    const managed =
      (homeFiles.servers && group === 'mcp') ||
      ((homeFiles.settings || installation(target.solver).profile?.config) &&
        path === nativeConfig);
    const old = before.get(path),
      next = after.get(path);
    if (managed) {
      if (
        (group !== 'mcp' && (!old || !next)) ||
        (old && next && old.executable !== next.executable)
      )
        throw new TypeError('Only captured fields can be updated');
      continue;
    }
    const supported = single
      ? single.snapshot === path
      : group && Object.hasOwn(directories, group) && parts.length;
    if (supported) known.add(id);
    if (input.only && !input.only.includes(id)) continue;
    if (old && next && old.executable !== next.executable)
      throw new TypeError(
        'Native delivery cannot change executable permissions: ' + path,
      );
    if (old?.data === next?.data) continue;
    if (!supported) throw new TypeError('Unsupported native change: ' + path);
    const manifest = installation(target.solver).profile?.manifest;
    if (
      old &&
      manifest &&
      group === manifest.group &&
      path === id + '/' + manifest.file &&
      (registryRows ?? (await registry(target))).has(id)
    ) {
      // Deleting the files would leave a registered dependency or catalog
      // entry pointing at a missing package. Installation belongs to the host.
      if (!next)
        throw new TypeError(
          'Remove registered packages using the native installer',
        );
      const metadata = (file: ResourceFile) =>
        JSON.parse(Buffer.from(file.data, 'base64').toString('utf8'));
      const a = metadata(old),
        b = metadata(next);
      if (!manifest.compatible(a, b))
        throw new TypeError('Cannot replace a registered package identity');
    }
    if (old) inspectContent(old);
    if (next) inspectContent(next);
    const dir = single ? single.native : await mappedDirectory(target, id);
    requests.push({
      id,
      ...(directions.has(id) ? { switch: directions.get(id)! } : {}),
      ...(modes.has(path) && next ? { mode: modes.get(path)! } : {}),
      path: single ? dir : dir + '/' + parts.join('/'),
      before: old?.data ?? null,
      after: next?.data ?? null,
      executable: old?.executable ?? next?.executable ?? false,
    });
  }
  for (const selection of [input.only, input.allowRemoval])
    if (
      selection &&
      (!Array.isArray(selection) ||
        !selection.length ||
        selection.some((id) => !known.has(id)))
    )
      throw new TypeError('Unknown native resource selection');
  return { requested: requests, context: { before, after } };
}

export const { apply: applyNativeHome, rollback: rollbackNativeHome } =
  delivery(locateNative, differences, prepare);
