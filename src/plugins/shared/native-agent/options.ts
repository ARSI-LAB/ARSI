import type { JsonObject } from '../../../contracts/index.js';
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

/** Replace the first round's conversation selection while retaining other native arguments. */
export function continuationOptions(
  options: readonly string[],
  backend: 'claude' | 'opencode',
): string[] {
  const selection =
    backend === 'claude'
      ? /^(?:--session-id|--resume|--from-pr|-r)(?:=|$)/
      : /^(?:--session|-s)(?:=|$)/;
  const short = backend === 'claude' ? '-r' : '-s';
  const fork = backend === 'claude' ? '--fork-session' : '--fork';
  const result: string[] = [];
  for (let i = 0; i < options.length; i++) {
    // Both CLIs accept the boolean -c in short-option groups, e.g. -cs <id>.
    const arg = options[i]!.replace(/^-c+/, '-');
    if (arg === '-' || arg === '--continue' || arg === fork) continue;
    if (selection.test(arg)) {
      if (
        !arg.includes('=') &&
        options[i + 1] &&
        !options[i + 1]!.startsWith('-')
      )
        i++;
    } else if (!arg.startsWith(short)) {
      result.push(arg);
    }
  }
  return result;
}
