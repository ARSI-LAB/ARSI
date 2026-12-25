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

import type { DirectoryHome } from './inventory.js';
import type { Change } from './transaction.js';
import type { JsonObject } from '../../../contracts/json.js';

export type Registration = {
  id: string;
  path: string;
  field: string[];
  value: boolean;
};
type Table = Record<string, unknown>;
export interface RegistrationFormat {
  plugins?: 'index' | 'flags' | 'nestedFlags' | 'table';
  servers?: string;
  list?: (
    target: DirectoryHome,
    data: Table,
  ) => Promise<Map<string, Registration>>;
  address?: (row: Registration, data: Table) => (string | number)[];
  read?: (row: Registration, data: Table) => string | null;
  update?: (text: string, data: Table, change: Change) => string;
}
export interface Commands {
  home: string;
  command: string;
  list: string[];
  toggle: (action: string, name: string) => string[];
  environment: (home: string) => Record<string, string>;
  parse: (
    target: DirectoryHome,
    text: string,
    valid: (name: string) => boolean,
    add: (name: string, on: boolean) => void,
  ) => void;
}
export interface Installation {
  adapter?: {
    inspect: (
      input: import('./inventory.js').NativeHomeTarget,
    ) => Promise<{ resources: string[]; version: string }>;
    capture: (
      input: import('./inventory.js').NativeHomeTarget,
      ids: string[],
      path: string,
    ) => Promise<unknown>;
    apply: typeof import('./delivery.js').applyNativeHome;
    rollback: typeof import('./delivery.js').rollbackNativeHome;
    requiresVersion: boolean;
  };
  includeDefaults?: boolean;
  home?: string;
  locate?: (path: string) => Promise<string>;
  env?: string;
  base?: { env: string; directory: string };
  cli?: string;
  registries?: Record<string, RegistrationFormat>;
  cache?: (
    target: DirectoryHome,
    name: string,
    key?: string,
  ) => Promise<string | undefined>;
  registeredOnly?: string[];
  manifest?: {
    group: string;
    file: string;
    compatible: (a: JsonObject, b: JsonObject) => boolean;
  };
  commands?: Commands;
  switches?: {
    states: (
      target: DirectoryHome,
      executable: string,
    ) => Promise<Map<string, boolean>>;
    set: (
      target: DirectoryHome,
      executable: string,
      id: string,
      enabled: boolean,
    ) => Promise<void>;
  };
  identify?: (
    stdout: string,
    executable: string,
  ) => Promise<string | undefined>;
  module?: {
    snapshot: (name: string) => string | undefined;
    validate: (
      target: DirectoryHome,
      item: Change,
      file?: string,
    ) => Promise<void>;
  };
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
