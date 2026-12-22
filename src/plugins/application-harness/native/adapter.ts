import type { Change } from './transaction.js';
import type { JsonObject } from '../../../contracts/json.js';

export interface Installation {
  includeDefaults?: boolean;
  home?: string;
  locate?: (path: string) => Promise<string>;
  env?: string;
  base?: { env: string; directory: string };
  cli?: string;
  config?: {
    path: string;
    fields: (text: string) => { id: string; field: string[]; value: unknown }[];
    snapshot: (text: string, ids: string[]) => string;
    update: (text: string, change: Change) => string;
  };
  checkRole?: (role: string) => void;
  registrationScope?: {
    roles: string[];
    expand: (
      root: string,
      scope: JsonObject,
    ) => Promise<{ editable: JsonObject; removals: Record<string, string> }>;
    verify: (
      path: string,
      fields: JsonObject,
      before: string,
      after: string | null,
      dropped: string[],
    ) => void;
    authorize: (
      path: string,
      native: unknown,
      entries: JsonObject[],
      protectedPaths: string[],
      removals: Record<string, string>,
      grants: Record<string, string[]>,
    ) => void;
  };
  register?: (url: string) => Record<string, unknown>;
  endpoint?: string;
  disabledServer?: boolean;
  extra?: (key: string, value: unknown) => boolean;
  checkServer?: (server: Record<string, unknown>) => void;

  directories: Record<string, string>;
  files: {
    agents?: string;
    nestedAgents?: boolean;
    settings?: { path: string; keys: string[] };
    servers?: { path: string; table: string; type?: string };
    pluginCache?: string;
  };
}
