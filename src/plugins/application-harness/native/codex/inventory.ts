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

import { join, dirname } from 'node:path';
import { stringify } from 'smol-toml';
import { unknownKeys as rejectUnknown } from '../../../../shared/json.js';
import {
  agentSettings,
  codexSettings,
  codexTable,
  pluginId,
  serverSettings,
} from '../format.js';
import {
  checkPrivate,
  cacheRoot,
  checked,
  entries,
  locate,
  maybeStat,
  parseConfig,
  readData,
  type CodexHomeTarget,
  type Location,
} from './config.js';
import { collectFiles, type ResourceFile } from '../format.js';
import { captureFiles } from '../capture.js';
import {
  parseResourceServers,
  readSkillSnapshot,
  validateSnapshot,
} from '../format.js';

export interface CodexHomeSelection {
  skills?: string[];
  plugins?: string[];
  settings?: string[];
  mcpServers?: string[];
  subagents?: string[];
}

async function inspect(target: Location, config: Record<string, unknown>) {
  const settings = codexSettings.filter((key) => Object.hasOwn(config, key));
  const agents = codexTable(config, 'agents');
  settings.push(
    ...agentSettings
      .filter((key) => Object.hasOwn(agents, key))
      .map((key) => 'agents.' + key),
  );
  const plugins = Object.keys(codexTable(config, 'plugins'))
    .filter((key) => pluginId.test(key))
    .map((name) => ({
      name,
      enabled: codexTable(codexTable(config, 'plugins'), name).enabled === true,
    }));
  const limitations = [
    'Only this config layer is inspected. Profile, trust, policy, shell and project overrides may change effective behavior.',
    'Only explicit native files are portable. Evaluator tool relays, patching, credentials and network restrictions are not installed.',
  ];
  if (config.skills || config.profiles)
    limitations.push(
      'Skill exclusions or profiles require independent verification.',
    );
  if (target.scope === 'project')
    limitations.push(
      'Project scope uses .agents/skills. Plugin cache capture requires user scope.',
    );
  const skillNames = (await entries(target, 'skills'))
    .filter(
      (entry) =>
        entry.isDirectory() && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(entry.name),
    )
    .map((entry) => entry.name);
  const skills: string[] = [];
  for (const name of skillNames) {
    const path = await checked(target, 'skills/' + name + '/SKILL.md');
    if ((await maybeStat(path))?.isFile()) skills.push(name);
  }
  const files = (await entries(target, 'agents'))
    .filter((entry) => entry.isFile() && /^[\w-]+\.toml$/u.test(entry.name))
    .map((entry) => entry.name.slice(0, -5));
  return {
    ...target,
    settings,
    plugins,
    skills,
    agents: files.sort(),
    mcpServers: Object.keys(codexTable(config, 'mcp_servers')).filter((name) =>
      /^[\w-]+$/u.test(name),
    ),
    hooks:
      !!config.hooks ||
      !!(await maybeStat(await checked(target, 'hooks.json'))),
    limitations,
  };
}

export async function inspectCodexHome(target: CodexHomeTarget) {
  const install = await locate(target);
  return inspect(
    install,
    parseConfig((await readData(install, 'config.toml'))?.bytes),
  );
}

export async function captureCodexHome(
  target: CodexHomeTarget,
  selection: CodexHomeSelection,
  destination: string,
) {
  const install = await locate(target);
  const config = parseConfig((await readData(install, 'config.toml'))?.bytes);
  const inventory = await inspect(install, config);
  rejectUnknown(
    { ...selection },
    ['skills', 'settings', 'subagents', 'plugins', 'mcpServers'],
    'Codex capture',
  );
  const wanted = (role: keyof CodexHomeSelection, allowed: string[]) => {
    const ids = selection[role] ?? [];
    if (
      !Array.isArray(ids) ||
      ids.some((id) => !allowed.includes(id)) ||
      ids.length !== new Set(ids).size
    )
      throw new TypeError('Unknown or repeated Codex ' + role + ' selection');
    return ids;
  };
  const files: ResourceFile[] = [];
  const native: Record<string, unknown> = {};
  const add = (path: string, value: string | Buffer) =>
    files.push({
      path,
      data: Buffer.from(value).toString('base64'),
      executable: false,
    });
  for (const key of wanted('settings', inventory.settings)) {
    if (key.startsWith('agents.')) {
      const field = key.slice(7);
      native.agents = {
        ...codexTable(native, 'agents'),
        [field]: codexTable(config, 'agents')[field],
      };
    } else native[key] = config[key];
  }
  for (const id of wanted(
    'plugins',
    inventory.plugins.map((plugin) => plugin.name),
  )) {
    const enabled = codexTable(codexTable(config, 'plugins'), id).enabled;
    if (typeof enabled !== 'boolean')
      throw new TypeError('Missing explicit Codex plugin state');
    native.plugins = { ...codexTable(native, 'plugins'), [id]: { enabled } };
    const source = await checked(install, await cacheRoot(install, id));
    for (const item of await collectFiles(source))
      files.push({
        ...item,
        path: 'plugins/' + id.split('@')[0] + '/' + item.path,
      });
  }
  for (const name of wanted('skills', inventory.skills)) {
    for (const item of await collectFiles(
      await checked(install, 'skills/' + name),
    ))
      files.push({ ...item, path: 'skills/' + name + '/' + item.path });
  }
  for (const name of wanted('subagents', inventory.agents)) {
    const file = await readData(install, 'agents/' + name + '.toml');
    if (!file) throw new TypeError('Missing Codex agent');
    add('subagents/' + name + '/agent.toml', file.bytes);
  }
  for (const name of wanted('mcpServers', inventory.mcpServers)) {
    const server = codexTable(codexTable(config, 'mcp_servers'), name);
    // Never copy authentication, environment, commands or arbitrary private arguments from an existing installation.
    if (
      !server.url ||
      Object.keys(server).some(
        (key) => ![...serverSettings, 'url'].includes(key),
      )
    )
      throw new TypeError(
        'Only plain HTTP MCP servers without authentication are capturable',
      );
    const { url, ...controls } = server;
    if (Object.keys(controls).length)
      native.mcp_servers = {
        ...codexTable(native, 'mcp_servers'),
        [name]: controls,
      };
    add(
      'mcp/' + name + '.json',
      JSON.stringify({ name, transport: 'http', url }, null, 2) + '\n',
    );
  }
  if (Object.keys(native).length) add('native/config.toml', stringify(native));
  if (!files.length) throw new TypeError('Select at least one Codex resource');

  return captureFiles(
    destination,
    [
      install.home,
      ...(install.scope === 'project'
        ? [join(dirname(install.home), '.agents', 'skills')]
        : []),
    ],
    async (save, output) => {
      for (const file of files) await save(file);
      validateSnapshot(await readSkillSnapshot(output), 'codex');
      return inventory;
    },
  );
}

// Existing clients may also have authenticated or stdio servers. Their
// arguments and environment never enter a candidate or a diagnostic.
export async function codexInventory(target: CodexHomeTarget) {
  const location = await locate(target);
  const config = parseConfig((await readData(location, 'config.toml'))?.bytes);
  const inventory = await inspect(location, config);
  const omitted: string[] = [];
  const servers = inventory.mcpServers.filter((name) => {
    const entry = codexTable(codexTable(config, 'mcp_servers'), name);
    try {
      if (
        entry.url &&
        Object.keys(entry).every((k) => [...serverSettings, 'url'].includes(k))
      ) {
        const server = { name, transport: 'http', url: entry.url };
        parseResourceServers([server], 'codex');
        checkPrivate(JSON.stringify(server));
        return true;
      }
    } catch {
      /* Unsupported entries stay in the original Home. */
    }
    omitted.push('mcpServers/' + name);
    return false;
  });
  const plugins: string[] = [];
  for (const { name } of inventory.plugins) {
    if (location.scope === 'project') {
      omitted.push('plugins/' + name);
      continue;
    }
    if (
      (
        await entries(
          location,
          'plugins/cache/' + name.split('@')[1] + '/' + name.split('@')[0],
        )
      ).length
    )
      plugins.push(name);
    else omitted.push('plugins/' + name);
  }
  const selection = {
    skills: inventory.skills,
    plugins,
    settings: inventory.settings,
    subagents: inventory.agents,
    mcpServers: servers,
  };
  return {
    ...location,
    omitted,
    limitations: inventory.limitations,
    disabledResources: inventory.plugins
      .filter((p) => !p.enabled)
      .map((p) => 'plugins/' + p.name),
    resources: Object.entries(selection).flatMap(([group, names]) =>
      names.map((name) => group + '/' + name),
    ),
  };
}
export function captureSelected(
  target: CodexHomeTarget,
  ids: string[],
  destination: string,
) {
  const selection: CodexHomeSelection = {};
  for (const id of ids) {
    const [role, name] = id.split('/');
    (selection[role as keyof CodexHomeSelection] ??= []).push(name!);
  }
  return captureCodexHome(target, selection, destination);
}
