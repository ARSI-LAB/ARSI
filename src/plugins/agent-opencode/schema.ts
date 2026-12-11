import type { JsonSchema } from '../../contracts/index.js';
import {
  nativeOptionEnvironmentReference,
  nativeOptionsSchema,
} from '../shared/native-agent/options.js';

export type AgentOpenCodeConfig = {
  executable?: string;
  options?: string[];
  disabledPlugins?: string[];
  timeoutMs?: number;
};

const reservedFlags = [
  '-',
  '--',
  '-h',
  '--help',
  '-V',
  '--version',
  '--standalone',
  '--no-standalone',
  '--server',
  '--format',
  '--archived',
  '--no-archived',
  '--wizard',
  '--completions',
  '-v',
];
// The Effect CLI parses each short option before an attached value.
const reservedShortOptionGroup = '-[^-=][^=]*[hVv]';
export const argvOptionsSchema = nativeOptionsSchema(reservedFlags, [
  reservedShortOptionGroup,
]);

export const configSchema = {
  'x-rsi-agent-timeout': 'timeoutMs',
  type: 'object',
  additionalProperties: false,
  properties: {
    executable: { type: 'string', minLength: 1, default: 'opencode' },
    options: nativeOptionsSchema(reservedFlags, [
      // A reference before the value can change the short option group.
      `(?![^=]*${nativeOptionEnvironmentReference.source})${reservedShortOptionGroup}`,
    ]),
    disabledPlugins: {
      type: 'array',
      uniqueItems: true,
      items: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' },
    },
    timeoutMs: { type: 'integer', minimum: 1, maximum: 2147483647 },
  },
} satisfies JsonSchema;
