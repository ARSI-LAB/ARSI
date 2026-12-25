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

import type { RuntimeFactStore } from './storage/experiment-records.js';
import type {
  ArtifactStore,
  WorkspaceService,
  RuntimeContext,
} from '../contracts/index.js';
import { Registry } from './registry/index.js';
import { Manager } from './manager/index.js';
import { registerBuiltins } from './builtins.js';
import {
  homePluginDirectories,
  loadPluginDirectories,
} from './loaders/plugins.js';
/** Storage services become available after choosing an experiment. */
export type HostContext = Omit<RuntimeContext, 'artifacts' | 'workspaces'>;
export interface Runtime {
  context: HostContext;
  manager: Manager;
  registry: Registry;
  dispose(): Promise<void>;
}
export interface RuntimeOptions {
  /** Extension home, default ~/.arsi. Set false for an isolated embedded host. */
  homeDirectory?: string | false;
  /** Explicit extension directories with index.mjs exporting register(registry). Paths are relative to process.cwd(). */
  pluginDirectories?: readonly string[];
  context?: HostContext;
  rootDirectory?: string;
  directory?: string;
  registry?: Registry;
  /** Custom stores must reopen the same experiment's contents for subsequent reads. */
  artifactsFor?: (experimentId: string) => ArtifactStore;
  /** Execution needs commitAttempt to atomically publish a receipt and its budget. */
  facts?: RuntimeFactStore;
  workspacesFor?: (
    experimentId: string,
    artifacts: ArtifactStore,
  ) => WorkspaceService;
}
/** Embedders register additional definitions through the same Cordis registry, never a second config format. */
export async function createRuntime(
  options: RuntimeOptions = {},
): Promise<Runtime> {
  const registry = options.registry ?? new Registry();
  try {
    await registerBuiltins(registry);
    await loadPluginDirectories(registry, [
      ...(options.homeDirectory === false
        ? []
        : await homePluginDirectories(options.homeDirectory)),
      ...(options.pluginDirectories ?? []),
    ]);
  } catch (error) {
    await registry.dispose();
    throw error;
  }
  const manager = new Manager({ ...options, registry });
  registry.context.provide('rsiManager', manager);
  return {
    context: manager.context,
    manager,
    registry,
    async dispose() {
      await manager.dispose();
      await registry.dispose();
    },
  };
}
