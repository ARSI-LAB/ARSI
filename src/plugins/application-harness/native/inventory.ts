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

import { managedByCli, pluginStates } from './command-switch.js';
import { inactiveIds, archived } from './inactive.js';
import { registry, registryDirectory } from './registrations.js';
import { execFile } from 'node:child_process';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { promisify } from 'node:util';
import { captureFiles } from './capture.js';
import { candidateResourceDigest } from '../resources.js';
import { installation } from './registry.js';
import { checked, entries, maybeStat, readData } from './files.js';
import { captureFields, installedFields } from './fields.js';
import {
  defaultResourceFiles,
  collectFiles,
  resourceLocation,
  safePart,
} from './format.js';

export interface NativeHomeTarget {
  solver: string;
  home: string;
  executable?: string;
  scope?: 'user' | 'project';
}

export async function locateNative(input: NativeHomeTarget) {
  const { solver, executable } = input;
  const scope = input.scope ?? 'user';
  if (!Object.keys(installation(solver).homeDirectories).length)
    throw new TypeError('No directory adapter for ' + solver);
  if (!['user', 'project'].includes(scope) || !input.home?.trim())
    throw new TypeError('Expected an explicit native resource home');
  const home = resolve(input.home);
  if (!(await lstat(home)).isDirectory() || (await realpath(home)) !== home)
    throw new TypeError('Expected a real native resource home');
  let version = 'unverified';
  if (executable !== undefined) {
    if (!isAbsolute(executable))
      throw new TypeError('Pass an absolute path to a trusted executable');
    const cwd = await mkdtemp(join(tmpdir(), 'native-version-'));
    try {
      const { stdout } = await promisify(execFile)(executable, ['--version'], {
        cwd,
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 16384,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: cwd,
          USERPROFILE: cwd,
        },
      });
      const identified = await installation(solver).profile?.identify?.(
        stdout,
        executable,
      );
      if (identified) version = identified;
      else {
        const match = /\bv?(\d+\.\d+\.\d+[\w.-]*)/u.exec(stdout);
        if (!match?.[1]) throw new TypeError('Unrecognized native version');
        version = match[1];
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
  return { solver, scope, home, version };
}

export type DirectoryHome = Awaited<ReturnType<typeof locateNative>>;
export function nativePath(solver: string, id: string) {
  const dirs = installation(solver).homeDirectories;
  const [group, name, ...extra] = id.split('/');
  if (
    !group ||
    !Object.hasOwn(dirs, group) ||
    !name ||
    extra.length ||
    !/^[a-zA-Z0-9][\w.-]*$/u.test(name)
  )
    throw new TypeError('Invalid native resource ID ' + id);
  return dirs[group] + '/' + safePart(name);
}

export function singleResource(solver: string, id: string) {
  const { homeFiles } = installation(solver);
  const [group, name, ...rest] = id.split('/');
  if (!name || rest.length) return;
  if (group === 'plugins') {
    const snapshot = installation(solver).profile?.module?.snapshot(name);
    if (snapshot)
      return { native: nativePath(solver, id), snapshot: id + '/' + snapshot };
  }
  if (group === 'instructions' && homeFiles.instructions?.includes(name))
    return { native: name, snapshot: resourceLocation(solver, id).path };
  if (
    group === 'subagents' &&
    homeFiles.agents &&
    /^[A-Za-z0-9][\w-]{0,63}$/u.test(name)
  ) {
    const suffix = installation(solver).agentFormat === 'toml' ? 'toml' : 'md';
    const file = 'agent.' + suffix;
    return {
      native:
        homeFiles.agents +
        '/' +
        name +
        (homeFiles.nestedAgents ? '/' + file : '.' + suffix),
      snapshot: id + '/' + file,
    };
  }
}

export async function mappedDirectory(target: DirectoryHome, id: string) {
  const fallback = nativePath(target.solver, id);
  const registered = await registryDirectory(target, id);
  if (registered) return registered;
  if (
    id.startsWith('plugins/') &&
    installation(target.solver).profile?.cache &&
    (await registry(target)).has(id)
  )
    throw new TypeError(
      'Cannot resolve the registered plugin in this scope: ' + id,
    );
  const { pluginCache } = installation(target.solver).homeFiles;
  if (!pluginCache || !id.startsWith('plugins/')) return fallback;
  const base = pluginCache + '/' + id.split('/')[1];
  const version = (await readData(target, base + '/.active-version'))?.bytes
    .toString('utf8')
    .trim();
  if (!version || !/^[A-Za-z0-9][\w.-]*$/u.test(version))
    throw new TypeError('Expected active native plugin version');
  return base + '/' + safePart(version);
}

export async function inspectNativeHome(input: NativeHomeTarget) {
  const target = await locateNative(input);
  const { homeDirectories, manifests, homeFiles } = installation(target.solver);
  const resources = [...(await installedFields(target)).keys()];
  for (const file of homeFiles.instructions ?? []) {
    if ((await maybeStat(await checked(target, file)))?.isFile())
      resources.push('instructions/' + file);
  }
  if (homeFiles.agents)
    for (const item of await entries(target, homeFiles.agents)) {
      const id =
        'subagents/' +
        (item.isDirectory()
          ? item.name
          : item.name.replace(/\.(?:md|toml)$/u, ''));
      const mapped = singleResource(target.solver, id);
      if (
        mapped &&
        (mapped.native === homeFiles.agents + '/' + item.name ||
          mapped.native === homeFiles.agents + '/' + item.name + '/agent.md') &&
        (await maybeStat(await checked(target, mapped.native)))?.isFile() &&
        !resources.includes(id)
      )
        resources.push(id);
    }
  for (const [group, directory] of Object.entries(homeDirectories)) {
    for (const item of await entries(
      target,
      group === 'plugins' && homeFiles.pluginCache
        ? homeFiles.pluginCache
        : directory,
    )) {
      if (!/^[a-zA-Z0-9][\w.-]*$/u.test(item.name)) continue;
      const id = group + '/' + item.name;
      if (group === 'plugins' && installation(target.solver).profile?.module) {
        const mapped = singleResource(target.solver, id);
        if (mapped) {
          if (
            item.isFile() &&
            (await maybeStat(await checked(target, mapped.native)))?.isFile()
          )
            resources.push(id);
          continue;
        }
      }
      if (!item.isDirectory()) continue;
      if (
        ['node_modules', 'auth.json', 'credentials.json'].includes(
          item.name.toLowerCase(),
        )
      )
        continue;
      if (
        group === 'plugins' &&
        homeFiles.pluginCache &&
        !(await readData(
          target,
          homeFiles.pluginCache + '/' + item.name + '/.active-version',
        ))
      )
        continue;
      const path = await mappedDirectory(target, id);
      const manifest = installation(target.solver).profile?.manifest;
      const markers =
        manifest?.group === group
          ? [manifest.file]
          : group === 'skills'
            ? ['SKILL.md']
            : group === 'packages'
              ? ['manifest.json']
              : group === 'extensions'
                ? ['package.json']
                : group === 'plugins'
                  ? manifests
                  : [];
      if (markers.length) {
        let found = false;
        for (const marker of markers) {
          const stat = await maybeStat(
            await checked(target, path + '/' + marker),
          );
          if (stat?.isFile()) {
            found = true;
            break;
          }
        }
        if (!found) continue;
      } else if (
        !(await collectFiles(await checked(target, path), undefined, true))
          .length
      ) {
        // Some hosts discover resources without manifests. Parking may
        // leave empty parent directories, which are not live packages.
        continue;
      }
      resources.push(id);
    }
  }
  const switches = await registry(target);
  for (const id of switches.keys()) {
    if (!id.startsWith('plugins/') || resources.includes(id)) continue;
    const dir = await registryDirectory(target, id);
    if (!dir) continue;
    for (const marker of manifests)
      if (
        (await maybeStat(await checked(target, dir + '/' + marker)))?.isFile()
      ) {
        resources.push(id);
        break;
      }
  }
  const listed =
    input.executable &&
    target.scope === 'user' &&
    resources.some((id) => managedByCli(target.solver, id))
      ? await pluginStates(target, input.executable)
      : new Map<string, boolean>();
  const inactive = await inactiveIds(target);
  for (const id of inactive) {
    if (resources.includes(id))
      throw new TypeError('Conflicting active and inactive resource ' + id);
    resources.push(id);
  }
  return {
    ...target,
    inactive,
    disabledResources: [
      ...inactive,
      ...resources.filter(
        (id) => switches.get(id)?.value === false || listed.get(id) === false,
      ),
    ].sort(),
    nativeSwitches: resources
      .filter((id) => switches.has(id) || listed.has(id))
      .sort(),
    homeDirectories,
    resources: resources.sort(),
    limitations: limitations(target),
  };
}

export function limitations(target: DirectoryHome) {
  return [
    ...(target.version.startsWith('unknown-')
      ? [
          'The CLI reports an unknown version. The receipt identifies only its launcher.',
        ]
      : []),
    ...(target.version === 'unverified'
      ? ['Runtime version not checked. Supply an executable to probe it.']
      : []),
    'Only selected existing settings, public HTTP MCP entries and named files are managed. Plugin installation and approvals remain external. Verify loading in a new session.',
  ];
}

export async function validateNativeRoot(solver: string, root: string) {
  await candidateResourceDigest(root, solver);
}

export async function captureNativeHome(
  input: NativeHomeTarget,
  ids: string[],
  destination: string,
) {
  const inventory = await inspectNativeHome(input);
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !inventory.resources.includes(id))
  )
    throw new TypeError('Select existing native resources by ID');
  return captureFiles(destination, [inventory.home], async (save, output) => {
    if (installation(input.solver).profile?.includeDefaults) {
      // Match named resource resolution. Neither graph nor factory is a writeback target.
      for (const file of await defaultResourceFiles(input.solver))
        await save(file);
    }
    const visible = ids.filter((id) => !inventory.inactive.includes(id));
    for (const file of await captureFields(inventory, visible))
      await save(file);
    const disabled = ids.filter((id) =>
      inventory.disabledResources.includes(id),
    );
    if (disabled.length)
      await save({
        path: 'activation.json',
        executable: false,
        data: Buffer.from(
          JSON.stringify(
            Object.fromEntries(disabled.map((id) => [id, false])),
            null,
            2,
          ) + '\n',
        ).toString('base64'),
      });
    for (const id of ids) {
      if (inventory.inactive.includes(id)) {
        for (const file of await archived(inventory, id)) await save(file);
        continue;
      }
      if (/^(?:settings|mcpServers)\//u.test(id)) continue;
      const single = singleResource(input.solver, id);
      if (single) {
        const [file] = await collectFiles(
          await checked(inventory, single.native),
        );
        await save({ ...file!, path: single.snapshot });
        continue;
      }
      const source = await checked(
        inventory,
        await mappedDirectory(inventory, id),
      );
      for (const file of await collectFiles(source))
        await save({ ...file, path: id + '/' + file.path });
    }
    await validateNativeRoot(input.solver, output);
    return { ...inventory, captured: ids };
  });
}
