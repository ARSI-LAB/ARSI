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

import { installation } from './registry.js';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify, stripVTControlCharacters } from 'node:util';
import type { DirectoryHome } from './inventory.js';
export function managedByCli(solver: string, id: string) {
  const profile = installation(solver).profile;
  return (
    !!(profile?.commands || profile?.switches) &&
    /^plugins\/[A-Za-z0-9][\w.-]*$/u.test(id)
  );
}

// CLI-owned state spans a versioned registry or a SQLite database. Never
// reconstruct it from a partial JSON snapshot or copy an entire private DB.
async function invoke(
  target: DirectoryHome,
  executable: string,
  args: string[],
) {
  const commands = installation(target.solver).profile?.commands;
  if (
    !commands ||
    target.scope !== 'user' ||
    basename(target.home) !== commands.home ||
    target.version === 'unverified'
  )
    throw new TypeError(
      'Select the verified user installation and a trusted executable',
    );
  const cwd = await mkdtemp(join(tmpdir(), 'native-switch-'));
  const home = dirname(target.home);
  try {
    const { stdout } = await promisify(execFile)(
      executable,
      [commands.command, ...args],
      {
        cwd,
        windowsHide: true,
        timeout: 45000,
        maxBuffer: 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: home,
          USERPROFILE: home,
          ...commands.environment(target.home),
          DISABLE_AUTOUPDATER: '1',
          DISABLE_TELEMETRY: '1',
          NO_COLOR: '1',
          CI: 'true',
          LANG: 'C.UTF-8',
          npm_config_offline: 'true',
          GIT_TERMINAL_PROMPT: '0',
          HTTP_PROXY: 'http://127.0.0.1:1',
          HTTPS_PROXY: 'http://127.0.0.1:1',
        },
      },
    );
    return stripVTControlCharacters(stdout);
  } catch {
    throw new Error(
      'Native plugin command failed. Check the installed CLI and its user scope.',
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export function parsePluginList(target: DirectoryHome, text: string) {
  const result = new Map<string, boolean>();
  function add(name: string, on: boolean) {
    const key = 'plugins/' + name;
    if (result.has(key)) throw new TypeError('Ambiguous local plugin ' + key);
    result.set(key, on);
  }
  const parse = installation(target.solver).profile?.commands?.parse;
  parse?.(
    target,
    text,
    (name) => managedByCli(target.solver, 'plugins/' + name),
    add,
  );
  return result;
}

export async function pluginStates(target: DirectoryHome, executable: string) {
  const profile = installation(target.solver).profile;
  if (profile?.switches) return profile.switches.states(target, executable);
  if (!profile?.commands)
    throw new TypeError('Unsupported native plugin commands');
  return parsePluginList(
    target,
    await invoke(target, executable, profile.commands.list),
  );
}

export async function switchPlugin(
  target: DirectoryHome,
  executable: string,
  id: string,
  enabled: boolean,
) {
  if (!managedByCli(target.solver, id))
    throw new TypeError('Unexpected native plugin ID');
  const profile = installation(target.solver).profile;
  if (profile?.switches)
    return profile.switches.set(target, executable, id, enabled);
  const commands = profile?.commands;
  if (!commands) throw new TypeError('Unsupported native plugin commands');
  const name = id.slice('plugins/'.length);
  const read = async () => (await pluginStates(target, executable)).get(id);
  const set = async (on: boolean) => {
    const action = on ? 'enable' : 'disable';
    await invoke(target, executable, commands.toggle(action, name));
    if ((await read()) !== on)
      throw new Error('Native plugin state did not change');
  };
  if ((await read()) !== !enabled)
    throw new Error('Concurrent native plugin edit');
  try {
    await set(enabled);
  } catch (cause) {
    try {
      const current = await read();
      if (current === undefined) throw new Error('Native state unavailable');
      if (current === enabled) await set(!enabled);
    } catch (recovery) {
      throw new AggregateError(
        [cause, recovery],
        'Verify native plugin state using the recovery receipt',
      );
    }
    throw cause;
  }
}
