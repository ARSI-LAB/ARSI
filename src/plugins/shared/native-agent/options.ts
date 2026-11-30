import type { JsonObject } from '../../../contracts/index.js';
import { validate } from '../../../shared/schema.js';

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
): string[] {
  const args = (options ?? []).map((option, index) =>
    option.replace(
      /(\$)?\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (match, escape: string | undefined, name: string) => {
        if (escape) return match.slice(1);
        const value = process.env[name];
        if (typeof value !== 'string')
          throw new Error(
            `${field}[${index}] references missing environment variable ${name}`,
          );
        return value;
      },
    ),
  );
  validate(schema, args, field);
  return args;
}
