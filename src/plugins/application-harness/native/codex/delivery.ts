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

import { canonical } from '../native-block.js';
import {
  agentSettings,
  codexSettings,
  codexTable,
  pluginId,
  serverSettings,
} from '../format.js';
import {
  cacheRoot,
  checkPrivate,
  locate,
  type CodexHomeTarget,
  type Location,
} from './config.js';
import { collectFiles, type ResourceFile } from '../format.js';
import { inspectContent } from '../capture.js';
import {
  delivery,
  type DeliveryRequest,
  compare,
  type Change,
  type ManagedRoot,
} from '../transaction.js';
import { codexFields, isRegistration } from './fields.js';
import {
  checkAlias,
  checkLocalCache,
  codexRegistrations,
  installedFiles,
  localCache,
  pluginAlias,
  pluginBindings,
  validateRegistration,
} from './plugins.js';
import {
  readSkillSnapshot,
  snapshotFiles,
  validateSnapshot,
  type SkillSnapshot,
} from '../format.js';
import { createHash } from 'node:crypto';

export type ApplyCodexHomeOptions = DeliveryRequest<CodexHomeTarget>;
function fields(snapshot: SkillSnapshot) {
  const entries = new Map<
    string,
    { id: string; field: string[]; value: string }
  >();
  const add = (id: string, field: string[], value: unknown) =>
    entries.set(JSON.stringify(field), {
      id,
      field,
      value: JSON.stringify(value),
    });
  const native = snapshot.native ?? {};
  for (const [name, value] of Object.entries(native)) {
    if (codexSettings.includes(name)) add('settings/' + name, [name], value);
  }
  for (const [name, value] of Object.entries(codexTable(native, 'agents')))
    add('settings/agents.' + name, ['agents', name], value);
  for (const [id, state] of Object.entries(codexTable(native, 'plugins')))
    add(
      'plugins/' + id,
      ['plugins', id, 'enabled'],
      codexTable({ state }, 'state').enabled,
    );
  for (const [name, group] of Object.entries(codexTable(native, 'mcp_servers')))
    for (const [key, value] of Object.entries(codexTable({ group }, 'group')))
      add('mcpServers/' + name, ['mcp_servers', name, key], value);
  for (const server of snapshot.servers ?? []) {
    if (server.transport !== 'http')
      throw new TypeError('Cannot apply non-HTTP MCP server');
    add(
      'mcpServers/' + server.name,
      ['mcp_servers', server.name, 'url'],
      server.url,
    );
  }
  return entries;
}

function serverDigest(block: string | null) {
  return createHash('sha256')
    .update(block ?? '')
    .digest('hex');
}

function serverIdentity(values: ReturnType<typeof fields>, id: string) {
  const group = Object.fromEntries(
    [...values.values()]
      .filter((row) => row.id === id)
      .map((row) => [row.field[2]!, JSON.parse(row.value)]),
  );
  return serverDigest(canonical(group));
}

async function differences(target: Location, input: ApplyCodexHomeOptions) {
  const load = async (root: string) => {
    if (!(await collectFiles(root, undefined, true)).length)
      return { skills: [], digest: '' };
    const snapshot = await readSkillSnapshot(root);
    validateSnapshot(snapshot, 'codex');
    return snapshot;
  };
  const [baseline, candidate] = await Promise.all([
    load(input.baseline),
    load(input.candidate),
  ]);
  const selected = (id: string) =>
    !input.only ||
    input.only.some((value) => value === id || value === pluginAlias(id));
  const known = new Set<string>();
  const state = fields(baseline);
  const future = fields(candidate);
  const files = (s: SkillSnapshot) =>
    new Map(
      snapshotFiles(s)
        .filter((f) => /^(skills|plugins|subagents)\//u.test(f.path))
        .map((f) => [f.path, f]),
    );
  const originals = files(baseline);
  const next = files(candidate);
  const plugins = pluginBindings(state, future, originals, next);
  const requested = codexRegistrations(state, future, known, selected, input);
  const registrationIds = new Set(requested.map((item) => item.id));
  for (const key of new Set([...state.keys(), ...future.keys()])) {
    const original = state.get(key);
    const next = future.get(key);
    const { id, field } = original ?? next!;
    known.add(id);
    if (!selected(id)) continue;
    if (!original || !next)
      throw new TypeError('Only captured settings can be updated: ' + id);
    if (original.value !== next.value)
      requested.push({
        path: 'config.toml',
        id,
        field,
        ...(field[0] === 'mcp_servers' && {
          serverIdentity: {
            before: serverIdentity(state, id),
            after: serverIdentity(future, id),
          },
        }),
        before: original.value,
        after: next.value,
      });
  }
  const caches = new Map<string, string>();
  const seen = new Set<string>();
  for (const relative of new Set([...originals.keys(), ...next.keys()])) {
    const [role, name, ...parts] = relative.split('/') as [
      string,
      string,
      ...string[],
    ];
    const plugin = plugins.get(name);
    const id = role + '/' + (role === 'plugins' ? (plugin ?? name) : name);
    known.add(id);
    if (!selected(id)) continue;
    const oldFile = originals.get(relative);
    const newFile = next.get(relative);
    if (
      oldFile?.data === newFile?.data &&
      oldFile?.executable === newFile?.executable
    )
      continue;
    if (oldFile && newFile && oldFile.executable !== newFile.executable)
      throw new TypeError('Cannot change executable permission ' + relative);
    let path = relative;
    if (role === 'plugins') {
      if (!plugin)
        throw new TypeError('Cannot install an uncaptured Codex plugin');
      if (
        plugin.endsWith('@arsi-local') &&
        !registrationIds.has(id) &&
        parts.join('/') === '.codex-plugin/plugin.json' &&
        (await localCache(target, plugin, originals)) !==
          (await localCache(target, plugin, next))
      )
        throw new TypeError(
          'Cannot modify an installed plugin version. Remove the old version and install the new version separately.',
        );
      if (!caches.has(plugin))
        caches.set(
          plugin,
          registrationIds.has(id)
            ? await localCache(target, plugin, newFile ? next : originals)
            : await cacheRoot(target, plugin),
        );
      path = caches.get(plugin)! + '/' + parts.join('/');
    } else if (role === 'subagents') path = 'agents/' + name + '.toml';
    if (seen.has(path.toLowerCase()))
      throw new TypeError('Ambiguous Codex file');
    seen.add(path.toLowerCase());
    requested.push({
      id,
      path,
      before: oldFile?.data ?? null,
      after: newFile?.data ?? null,
      executable: oldFile?.executable ?? newFile?.executable ?? false,
    });
  }

  for (const id of known) if (pluginAlias(id)) known.add(pluginAlias(id)!);
  for (const list of [input.only, input.allowRemoval])
    if (
      list &&
      (!Array.isArray(list) ||
        !list.length ||
        list.some((id) => !known.has(id)))
    )
      throw new TypeError('Unknown or empty Codex selection');
  const conflicts: string[] = [];
  for (const id of new Set(
    requested
      .filter((item) => item.id.startsWith('skills/'))
      .map((item) => item.id),
  )) {
    const installed = await installedFiles(target, id);
    const prefix = id + '/';
    function matches(files: Map<string, ResourceFile>) {
      return (
        installed.length ===
          [...files.keys()].filter((path) => path.startsWith(prefix)).length &&
        installed.every((item) => {
          const expected = files.get(prefix + item.path);
          return (
            item.data === expected?.data &&
            (item.path === 'SKILL.md' ||
              item.executable === expected.executable)
          );
        })
      );
    }
    if (!matches(originals) && !matches(next))
      conflicts.push(id + ' (installed skill contents changed)');
  }
  // A changed enablement flag could otherwise activate different code after a marketplace update.
  for (const [name, plugin] of plugins) {
    const id = 'plugins/' + plugin;
    if (!requested.some((change) => change.id === id)) continue;
    await checkAlias(target, plugin);
    const base = caches.get(plugin) ?? (await cacheRoot(target, plugin));
    const installed = await installedFiles(target, base);
    const prefix = 'plugins/' + name + '/';
    const byPath = new Map(installed.map((file) => [prefix + file.path, file]));
    const contents = new Set([
      ...originals.keys(),
      ...next.keys(),
      ...byPath.keys(),
    ]);
    for (const path of contents) {
      if (!path.startsWith(prefix)) continue;
      const value = byPath.get(path);
      const matches = (file?: ResourceFile) =>
        value?.data === file?.data && value?.executable === file?.executable;
      if (!matches(originals.get(path)) && !matches(next.get(path))) {
        conflicts.push(id + ' (installed plugin contents changed)');
        break;
      }
    }
  }
  return { requested, context: conflicts, alias: pluginAlias };
}

function validateChange(change: Change) {
  const { path, field, before, after } = change;
  if (
    change.mode !== undefined &&
    (!Number.isInteger(change.mode) || change.mode < 0 || change.mode > 0o777)
  )
    throw new TypeError('Invalid Codex restore permissions');
  if (field) {
    if (Array.isArray(field) && isRegistration(field))
      return validateRegistration(change);
    if (
      path !== 'config.toml' ||
      !Array.isArray(field) ||
      !(
        (field.length === 1 && codexSettings.includes(field[0]!)) ||
        (field.length === 2 &&
          field[0] === 'agents' &&
          agentSettings.includes(field[1]!)) ||
        (field.length === 3 &&
          field[0] === 'plugins' &&
          pluginId.test(field[1]!) &&
          field[2] === 'enabled') ||
        (field.length === 3 &&
          field[0] === 'mcp_servers' &&
          /^[\w-]+$/u.test(field[1]!) &&
          ['url', ...serverSettings].includes(field[2]!))
      )
    )
      throw new TypeError('Invalid Codex restore setting');
  } else if (
    !/^(skills\/[\w-]+\/(?:SKILL\.md|agents\/openai\.yaml|(?:references|scripts|assets)\/.+)|agents\/[\w-]+\.toml|plugins\/cache\/[\w.-]+\/[\w.-]+\/[\w.-]+\/.+)$/u.test(
      path,
    )
  )
    throw new TypeError('Invalid Codex restore file');
  else {
    const parts = path.split('/');
    const id =
      parts[0] === 'skills'
        ? parts.slice(0, 2).join('/')
        : parts[0] === 'agents'
          ? 'subagents/' + parts[1]!.slice(0, -5)
          : 'plugins/' + parts[3] + '@' + parts[2];
    if (change.id !== id) throw new TypeError('Invalid Codex restore resource');
  }
  for (const value of [before, after]) {
    if (value === null) continue;
    if (field) checkPrivate(value);
    else inspectContent({ path, data: value, executable: !!change.executable });
  }
}

async function prepare(
  target: Location,
  requested: Change[],
  preflight: string[] = [],
) {
  requested.forEach(validateChange);
  const plan = await compare(target, requested, codexFields);
  const versionRoots = new Map<string, ManagedRoot>();
  // Compare the whole registration, including unchanged URL and tool filters.
  // Also guard a rollback whose individual fields are already at their target.
  const { changes, conflicts } = plan;
  const config = plan.inspected.get('config.toml');
  for (const item of requested) {
    if (item.field?.[0] !== 'mcp_servers' || isRegistration(item.field))
      continue;
    const block = item.field.slice(0, 2);
    const current =
      config?.current &&
      serverDigest(codexFields.read(config.current.bytes, block));
    const next =
      config?.next && serverDigest(codexFields.read(config.next.bytes, block));
    const expected = item.serverIdentity;
    if (
      !expected ||
      !current ||
      (current !== expected.before && current !== expected.after) ||
      next !== expected.after
    ) {
      if (!conflicts.some((issue) => issue.startsWith(item.id + ' (')))
        conflicts.push(item.id + ' (MCP registration changed, capture again)');
    }
  }
  for (const issue of preflight) {
    const prefix = issue.split(' (')[0] + ' (';
    if (!conflicts.some((other) => other.startsWith(prefix)))
      conflicts.push(issue);
  }
  // A lifecycle change must not adopt an existing package, even if a few of
  // its files already match the proposed content.
  for (const state of requested.filter(
    (c) => c.field?.[0] === 'plugins' && isRegistration(c.field),
  )) {
    const group = requested.filter((item) => item.id === state.id);
    const planned = changes.filter((item) => item.id === state.id);
    if (planned.length && planned.length !== group.length && !conflicts.length)
      conflicts.push(state.id + ' (partial local plugin registration)');
  }
  // Keep the complete package identity. A rollback must not silently
  // reactivate a tool that was changed since delivery.
  for (const id of new Set(
    changes.filter((c) => /^(?:skills|plugins)\//u.test(c.id)).map((c) => c.id),
  )) {
    const items = changes.filter((c) => c.id === id);
    const plugin = id.startsWith('plugins/')
      ? id.slice('plugins/'.length)
      : undefined;
    const local =
      !!plugin && items.some((c) => c.field && isRegistration(c.field));
    const manifest = local
      ? requested.find(
          (change) =>
            change.id === id &&
            change.path.endsWith('/.codex-plugin/plugin.json'),
        )
      : undefined;
    const root = local
      ? manifest?.path.slice(0, -'/.codex-plugin/plugin.json'.length)
      : plugin
        ? await cacheRoot(target, plugin)
        : id;
    if (
      !root ||
      (local &&
        plugin &&
        (!root.startsWith(
          'plugins/cache/arsi-local/' + plugin.split('@')[0] + '/',
        ) ||
          root.split('/').length !== 5))
    )
      throw new TypeError('Invalid local plugin cache');
    if (plugin?.endsWith('@arsi-local')) {
      await checkLocalCache(target, plugin, root);
      versionRoots.set(id, {
        path: root,
        removing: items.some(
          (c) => c.field && isRegistration(c.field) && c.after === null,
        ),
      });
    }
    const installed = new Map(
      (await installedFiles(target, root)).map((file) => [
        root + '/' + file.path,
        { data: file.data, executable: file.executable },
      ]),
    );
    const digest = () =>
      createHash('sha256')
        .update(JSON.stringify([...installed].sort()))
        .digest('hex');
    const current = digest();
    if (
      items.some(
        (change) => change.cacheDigest && change.cacheDigest !== current,
      )
    ) {
      conflicts.push(
        id +
          (plugin
            ? ' (plugin changed since delivery)'
            : ' (skill changed since delivery)'),
      );
      continue;
    }
    for (const item of items) {
      if (item.field) continue;
      if (!item.path.startsWith(root + '/'))
        throw new TypeError('Invalid Codex package path');
      if (item.after === null) installed.delete(item.path);
      else
        installed.set(item.path, {
          data: item.after,
          executable:
            installed.get(item.path)?.executable ??
            (process.platform !== 'win32' &&
              (item.mode !== undefined
                ? !!(item.mode & 0o111)
                : !!item.executable)),
        });
    }
    const result = digest();
    for (const item of items) item.cacheDigest = result;
  }
  const limitations = [
    'Does not install CLI binaries, model endpoints, network controls, task MCP services or Evaluator-provided tools.',
    'Project trust and higher-priority configuration may override this layer. Recheck in a fresh Codex session.',
  ];
  if (changes.some((c) => c.path.startsWith('plugins/')))
    limitations.push(
      'Changes affect the installed plugin cache. Marketplace updates can replace cached files.',
    );
  return { plan, limitations, managedRoots: versionRoots };
}

export const { apply: applyCodexHome, rollback: rollbackCodexHome } = delivery(
  locate,
  differences,
  prepare,
  'Codex',
);
