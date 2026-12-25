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

import {
  agentToolProject,
  deliverySupplement,
} from '../../../shared/agent-delivery.js';
import type { JsonObject, RuntimeContext } from '../../../contracts/index.js';
import { validate } from '../../../shared/schema.js';

export const nativeOptionEnvironmentReference =
  /(\$)?\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function nativeOptionsSchema(
  reservedFlags: readonly string[],
  reservedPatterns: readonly string[] = [],
): JsonObject {
  const shortFlags = reservedFlags
    .filter((flag) => /^-[A-Za-z]$/.test(flag))
    .map((flag) => flag[1])
    .join('');
  const reserved: string[] = [];
  if (reservedFlags.length)
    reserved.push(`(?:${reservedFlags.join('|')})(?:=|$)`);
  if (shortFlags) reserved.push(`-[${shortFlags}]`);
  reserved.push(...reservedPatterns);
  const guard = reserved.length ? `(?!${reserved.join('|')})` : '';
  return {
    type: 'array',
    description:
      'Extra CLI arguments in argv order. RSI reserves its protocol arguments.',
    items: { type: 'string', pattern: `^${guard}[^\\u0000]*$` },
  };
}

export function resolveNativeOptions(
  options: readonly string[] | undefined,
  schema: JsonObject,
  field: string,
): { args: string[]; diagnosticValues: string[] } {
  const diagnosticValues = new Set<string>();
  const args = (options ?? []).map((option, index) =>
    option.replace(
      nativeOptionEnvironmentReference,
      (match, escape: string | undefined, name: string) => {
        if (escape) return match.slice(1);
        const value = process.env[name];
        if (typeof value !== 'string')
          throw new Error(
            `${field}[${index}] references missing environment variable ${name}`,
          );
        if (value) diagnosticValues.add(value);
        return value;
      },
    ),
  );
  validate(schema, args, field);
  return {
    args,
    diagnosticValues: [...diagnosticValues],
  };
}

/** Binding selectors apply only to a task's first round. Independent jobs can run concurrently. */
export function resolveNativeSessionOptions(
  options: readonly string[] | undefined,
  schema: JsonObject,
  field: string,
  backend: 'claude' | 'opencode' | 'dsh',
  context: RuntimeContext,
  sessionId?: string,
): { args: string[]; diagnosticValues: string[] } {
  if (
    !sessionId &&
    !(
      agentToolProject in context && context[agentToolProject] === 'independent'
    ) &&
    !(deliverySupplement in context && context[deliverySupplement] === true)
  )
    return resolveNativeOptions(options, schema, field);
  // Discard unused session variables before expansion. An expanded value can
  // itself contain a selector, so also filter the arguments sent to the CLI.
  const { args, diagnosticValues } = resolveNativeOptions(
    withoutSessionSelectors(options ?? [], backend),
    schema,
    field,
  );
  return { args: withoutSessionSelectors(args, backend), diagnosticValues };
}

function withoutSessionSelectors(
  options: readonly string[],
  backend: 'claude' | 'opencode' | 'dsh',
): string[] {
  const selectors = {
    claude: ['--session-id', '--resume', '--from-pr', '-r'],
    opencode: ['--session', '-s'],
    dsh: ['--session-id', '--resume'],
  }[backend];
  const short = selectors.find((flag) => flag.length === 2);
  const switches: string[] = {
    claude: ['--continue', '--fork-session'],
    opencode: ['--continue', '--fork'],
    dsh: ['--continue'],
  }[backend];
  const result: string[] = [];
  for (let i = 0; i < options.length; i++) {
    // Claude and OpenCode also accept -c in short-option groups, e.g. -cs <id>.
    const raw = options[i]!;
    const arg = backend === 'dsh' ? raw : raw.replace(/^-c+/, '-');
    const name = arg.split('=', 1)[0]!;
    if (arg === '-' || switches.includes(name)) continue;
    if (selectors.includes(name)) {
      if (arg === name && options[i + 1] && !options[i + 1]!.startsWith('-'))
        i++;
    } else if (!short || !arg.startsWith(short)) {
      result.push(arg);
    }
  }
  return result;
}
