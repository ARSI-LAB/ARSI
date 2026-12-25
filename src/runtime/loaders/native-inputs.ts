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

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { JsonObject } from '../../contracts/json.js';
import { object, string } from '../../shared/json.js';
// Only the owner of a run or a Doctor probe may inspect the user's installation.
// Rehydrating a definition and reading an arbitrary Recipe have no such effect.
export type NativeOptions = {
  home?: string;
  scope?: 'user' | 'project';
  executable?: string;
};
export class NativeInputs {
  constructor(
    private readonly options?: NativeOptions,
    readonly artifacts?: Pick<
      import('../../contracts/index.js').ArtifactStore,
      'materialize'
    >,
  ) {}
  async workspace() {
    return (this.stage ??= await mkdtemp(join(tmpdir(), 'arsi-native-')));
  }
  private stage?: string;
  metadata?: JsonObject;
  previous?: JsonObject;
  async dispose() {
    if (this.stage) await rm(this.stage, { recursive: true, force: true });
  }
  // An explicit destination survives even when no installation is read.
  rememberTarget(name: string) {
    const saved = this.previous?.installation;
    if (saved) {
      const metadata = object(saved);
      if (metadata.solver !== name)
        throw new Error('Captured Harness changed since the original run');
      this.metadata = metadata;
      return;
    }
    const { home, scope, executable } = this.options ?? {};
    if (scope === 'project' && !home)
      throw new Error('Project discovery requires --home');
    this.metadata =
      home || scope || executable
        ? {
            solver: name,
            ...(home ? { home: resolve(home) } : {}),
            ...(scope ? { scope } : {}),
            ...(executable ? { executable: resolve(executable) } : {}),
          }
        : undefined;
  }
  async baseline(name: string, version: unknown) {
    this.rememberTarget(name);
    if (this.previous) {
      if (!this.metadata?.resources) return;
      const app = object(
        object(object(this.previous.recipe).application).config,
      );
      const directory = object(app.baseline ?? {}).directory;
      return directory ? string(directory) : undefined;
    }
    const { nativeDelivery } = await import('../builtins.js');
    const result = await nativeDelivery.discover(
      name,
      () => this.workspace(),
      typeof version === 'string' ? version : undefined,
      this.options,
    );
    this.metadata = result
      ? object(result.metadata)
      : { solver: name, ...this.metadata, resources: [] };
    return result?.directory;
  }
}
