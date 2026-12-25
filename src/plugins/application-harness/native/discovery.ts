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

import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { installation } from './registry.js';
import { maybeStat } from './files.js';
import { applyNativeHome, rollbackNativeHome } from './delivery.js';

import {
  captureNativeHome,
  inspectNativeHome,
  type NativeHomeTarget,
} from './inventory.js';

const directoryAdapter = {
  inspect: inspectNativeHome,
  capture: captureNativeHome,
  apply: applyNativeHome,
  rollback: rollbackNativeHome,
  requiresVersion: false,
};
export function getInstallation(solver: string) {
  return installation(solver).profile?.adapter ?? directoryAdapter;
}
export function defaultHome(solver: string) {
  const p = installation(solver).profile;
  const override = p?.env && process.env[p.env];
  if (override) {
    if (!isAbsolute(override))
      throw new Error('Use an absolute ' + p?.env + ' for native discovery');
    return override;
  }
  if (!p?.home) return;
  const parent = p.base && process.env[p.base.env];
  if (p.base && parent && isAbsolute(parent))
    return join(parent, p.base.directory);
  return join(homedir(), p.home);
}

async function installedCli(name: string) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, name + (process.platform === 'win32' ? '.exe' : ''));
    try {
      await access(file, constants.X_OK);
      return file;
    } catch (error) {
      if (
        !['ENOENT', 'ENOTDIR', 'EACCES'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        throw error;
    }
  }
}

export async function discover(
  solver: string,
  stage: () => Promise<string>,
  version?: string,
  options: Partial<NativeHomeTarget> = {},
) {
  const base = options.home ?? defaultHome(solver);
  const locate = installation(solver).profile?.locate;
  if (options.scope === 'project' && !options.home)
    throw new Error('Project discovery requires --home');
  const home = options.home ?? (base && locate ? await locate(base) : base);
  if (options.home && !(await maybeStat(options.home)))
    throw new Error('Specified native home does not exist');
  if (!home || !(await maybeStat(home))) return;
  const cli = installation(solver).profile?.cli;
  const executable = options.executable ?? (cli && (await installedCli(cli)));
  const { inspect, capture, requiresVersion } = getInstallation(solver);
  if (requiresVersion && !executable) {
    if (options.home)
      throw new Error('Install ' + solver + ' or pass --executable');
    return;
  }
  const target: NativeHomeTarget = {
    solver,
    home,
    scope: options.scope ?? 'user',
    ...(executable ? { executable } : {}),
  };
  const found = await inspect(target);
  if (
    version &&
    version !== 'latest' &&
    found.version !== 'unverified' &&
    found.version !== version
  )
    return {
      metadata: {
        ...target,
        home: resolve(home),
        version: found.version,
        resources: [],
        skipped: 'Installed version differs from requested release',
      },
    };
  const metadata = { ...target, ...found };
  if (!found.resources.length) return { metadata };
  const directory = join(await stage(), 'baseline');
  await capture(target, found.resources, directory);
  return { directory, metadata };
}
