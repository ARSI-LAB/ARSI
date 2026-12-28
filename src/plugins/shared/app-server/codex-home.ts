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

import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, parse } from 'node:path';
import type { JsonObject, RuntimeContext } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import { optionalFact } from '../../../shared/optional-fact.js';

function selectedHome(definition?: JsonObject | null): string {
  // Before isolation, every Codex thread used the launching environment.
  let home: string;
  if (
    definition &&
    Object.hasOwn(object(definition.plugins ?? {}), 'agent.codex')
  ) {
    if (definition.codexHome === undefined) return 'inherit';
    home = string(definition.codexHome, 'Locked Codex home');
  } else {
    home = process.env.ARSI_CODEX_HOME ?? join(homedir(), '.arsi', 'codex');
  }
  if (home === 'inherit') return home;
  if (
    !isAbsolute(home) ||
    home.includes('\0') ||
    (process.platform === 'win32' && parse(home).root.length === 1)
  )
    throw new Error(
      'ARSI_CODEX_HOME must be an absolute directory or "inherit".',
    );
  return normalize(home);
}

/** Keep the same native history on retry, without snapshotting any home contents. */
export function lockCodexHome(
  plugins: JsonObject,
  previous?: JsonObject,
): JsonObject {
  return Object.hasOwn(plugins, 'agent.codex')
    ? { codexHome: selectedHome(previous) }
    : {};
}

/** Build a private child environment for execution, workspace probes and native diagnostics. */
export async function codexEnvironment(
  context?: RuntimeContext,
): Promise<NodeJS.ProcessEnv> {
  const definition =
    context?.experimentId && context.facts
      ? await optionalFact(context.facts, 'definitions', context.experimentId)
      : undefined;
  const home = selectedHome(definition);
  const env = { ...process.env };
  // Windows process environments are case-insensitive, but a spread copy is not.
  for (const key of Object.keys(env)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (
      (process.platform === 'win32' &&
        name === 'CODEX_WINDOWS_REGISTERED_CORE') ||
      (home !== 'inherit' &&
        (name === 'CODEX_HOME' || name === 'CODEX_SQLITE_HOME'))
    )
      delete env[key];
  }
  if (home !== 'inherit') {
    try {
      await mkdir(home, { recursive: true, mode: 0o700 });
    } catch (cause) {
      throw new Error(
        'Cannot prepare the ARSI Codex home. Check ARSI_CODEX_HOME and directory permissions.',
        { cause },
      );
    }
    env.CODEX_HOME = home;
    env.CODEX_SQLITE_HOME = home;
  }
  return env;
}
