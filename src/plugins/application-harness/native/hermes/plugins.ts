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

import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import type { DirectoryHome } from '../inventory.js';
import { checked, entries, readData } from '../files.js';

// Hermes admits plugin changes through its package manager. Editing config.yaml
// directly would skip dependency resolution, removal checks and consent.
async function invoke(
  target: DirectoryHome,
  executable: string,
  args: string[],
) {
  if (
    target.solver !== 'hermes' ||
    target.scope !== 'user' ||
    !isAbsolute(target.home) ||
    basename(target.home) !== '.hermes' ||
    target.version === 'unverified' ||
    !isAbsolute(executable)
  )
    throw new TypeError('Select the verified Hermes user installation');
  await checked(target, 'config.yaml');
  await checked(target, 'plugins');
  const cwd = await mkdtemp(join(tmpdir(), 'hermes-control-'));
  const home = dirname(target.home);
  try {
    const { stdout } = await promisify(execFile)(
      executable,
      ['plugins', ...args],
      {
        cwd,
        windowsHide: true,
        timeout: 60000,
        maxBuffer: 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: home,
          USERPROFILE: home,
          HERMES_HOME: target.home,
          CI: 'true',
          LANG: 'C.UTF-8',
          NO_COLOR: '1',
          HERMES_SKIP_UPDATE_CHECK: '1',
          HERMES_NO_UPDATE_CHECK: '1',
          PYTHONDONTWRITEBYTECODE: '1',
          UV_OFFLINE: '1',
          PIP_NO_INDEX: '1',
          GIT_TERMINAL_PROMPT: '0',
          HTTP_PROXY: 'http://127.0.0.1:1',
          HTTPS_PROXY: 'http://127.0.0.1:1',
          ALL_PROXY: 'http://127.0.0.1:1',
        },
      },
    );
    return stdout;
  } catch {
    throw new Error(
      'Hermes plugin command failed. Check native admission, offline dependencies and existing user approvals.',
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const localName = /^[A-Za-z0-9][\w.-]*$/u;
function yaml(text: Buffer) {
  try {
    return parse(text.toString('utf8'), {
      maxAliasCount: 0,
      logLevel: 'silent',
    });
  } catch {
    throw new TypeError('Invalid Hermes plugin configuration');
  }
}

export async function hermesStates(
  target: DirectoryHome,
  executable: string,
): Promise<Map<string, boolean>> {
  const rows = JSON.parse(await invoke(target, executable, ['list', '--json']));
  if (!Array.isArray(rows))
    throw new TypeError('Unsupported Hermes plugin listing');
  const states = new Map<string, boolean>();
  const names = new Set<string>();
  // Hermes deduplicates by manifest name. A differently named directory can
  // shadow another plugin without a second row in the JSON listing.
  const candidates = new Map<string, unknown>();
  for (const dir of await entries(target, 'plugins')) {
    if (dir.isSymbolicLink())
      throw new TypeError('Unsafe Hermes plugin directory');
    if (!dir.isDirectory()) continue;
    const files = await readdir(join(target.home, 'plugins', dir.name));
    if (
      !files.some((f) =>
        ['plugin.yaml', 'plugin.yml', 'plugin.json'].includes(f),
      )
    )
      continue;
    const id = 'plugins/' + dir.name;
    const native =
      (await readData(target, id + '/plugin.yaml')) ??
      (await readData(target, id + '/plugin.yml'));
    // Portable packages and non-standard directory names can collide with
    // the native key even though we do not offer switches for those packages.
    const file = native ?? (await readData(target, id + '/plugin.json'));
    if (!file) continue;
    const data = yaml(file.bytes);
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new TypeError('Invalid Hermes plugin manifest');
    const name = data?.name ?? dir.name;
    if (names.has(name)) throw new TypeError('Ambiguous Hermes plugin name');
    names.add(name);
    if (
      !native ||
      !localName.test(dir.name) ||
      name !== dir.name ||
      (data?.kind && data.kind !== 'standalone')
    )
      continue;
    const init = await readData(target, id + '/__init__.py');
    if (
      !init ||
      (!data?.kind &&
        /register_(memory_provider|cron_scheduler|computer_use_provider|provider)|MemoryProvider|CronScheduler|ComputerUseProvider/u.test(
          init.bytes.toString('utf8'),
        ))
    )
      continue;
    candidates.set(name, data?.capabilities ?? []);
  }
  const seen = new Set<string>();
  for (const row of rows) {
    const name = row?.name;
    if (!candidates.has(name)) continue;
    if (seen.has(name)) throw new TypeError('Ambiguous Hermes plugin listing');
    seen.add(name);
    if (row.source !== 'user' || row.removed !== null || name === 'nemo_relay')
      continue;
    const required = candidates.get(name);
    if (!Array.isArray(required)) continue;
    if (required.length) {
      const config = await readData(target, 'config.yaml');
      const granted =
        config &&
        yaml(config.bytes)?.plugins?.entries?.[name]?.granted_capabilities;
      if (
        !Array.isArray(granted) ||
        !required.every(
          (cap) => typeof cap === 'string' && granted.includes(cap),
        )
      )
        continue;
    }
    if (!['enabled', 'disabled', 'not enabled'].includes(row.status))
      throw new TypeError('Unsupported Hermes plugin status');
    states.set('plugins/' + name, row.status === 'enabled');
  }
  return states;
}

export async function switchHermes(
  target: DirectoryHome,
  executable: string,
  id: string,
  on: boolean,
): Promise<void> {
  const read = async () => (await hermesStates(target, executable)).get(id);
  if ((await read()) !== !on)
    throw new Error(
      'Unsupported or concurrently edited Hermes user plugin. Check existing approvals.',
    );
  const name = id.slice('plugins/'.length);
  const set = async (enabled: boolean) => {
    await invoke(target, executable, [enabled ? 'enable' : 'disable', name]);
    if ((await read()) !== enabled)
      throw new Error('Hermes plugin state did not change');
  };
  try {
    await set(on);
  } catch (cause) {
    try {
      const current = await read();
      if (current === undefined) throw new Error('Hermes state unavailable');
      if (current === on) await set(!on);
    } catch (recovery) {
      throw new AggregateError(
        [cause, recovery],
        'Verify Hermes plugin state using the recovery receipt',
      );
    }
    throw cause;
  }
}
