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

import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseFileTree } from '../../contracts/index.js';
import { resourceChanges } from './provenance.js';
import { deliveryGrants } from './operations.js';
import * as nativeDelivery from './native/index.js';
import { editsSource } from './source-scope.js';
import { parseTarget } from '../shared/file-application/target.js';
import { object, string } from '../../shared/json.js';
import type { ArtifactStore, JsonObject } from '../../contracts/index.js';
export interface DeliveryOptions {
  candidate?: string;
  only?: string[];
  allowRemoval?: string[];
  confirm?: boolean;
}

export type Destination = Partial<nativeDelivery.NativeHomeTarget>;
export function installationTarget(
  name: string,
  request: Destination,
  locked: Record<string, unknown> = {},
): nativeDelivery.NativeHomeTarget {
  if (request.solver && request.solver !== name)
    throw new Error('Native target does not match experiment solver');
  const saved = object(locked.installation ?? {});
  if (!request.home && !saved.home && saved.skipped)
    throw new Error('Supply --home explicitly for a skipped installation');
  const home = request.home ?? saved.home ?? nativeDelivery.defaultHome(name);
  if (!home) throw new Error('Supply --home for this installation');
  const executable = request.executable ?? saved.executable;
  return {
    solver: name,
    home: string(home),
    scope: request.scope ?? (saved.scope === 'project' ? 'project' : 'user'),
    ...(executable ? { executable: string(executable) } : {}),
  };
}

export async function installCandidate({
  store,
  appConfig,
  targetSchema,
  name,
  request,
  options,
  locked,
  runtime,
  baselineArtifact,
  candidateArtifact,
  authored,
}: {
  store: ArtifactStore;
  appConfig: JsonObject;
  targetSchema: unknown;
  name: string;
  request: Destination;
  options: DeliveryOptions;
  locked: JsonObject;
  runtime: JsonObject;
  baselineArtifact: string;
  candidateArtifact: string;
  authored: boolean;
}) {
  const resourceProject =
    appConfig.root === 'project' &&
    !editsSource(
      parseTarget(targetSchema).entries,
      typeof appConfig.editSource === 'boolean'
        ? appConfig.editSource
        : undefined,
    );
  if (!resourceProject && (appConfig.root ?? 'resources') !== 'resources')
    throw new Error('Native delivery requires a resource experiment');
  const target = installationTarget(name, request, locked);
  const saved = object(locked.installation ?? {});
  const version =
    typeof runtime.version === 'string' && runtime.version !== 'latest'
      ? runtime.version
      : typeof saved.version === 'string' && saved.version !== 'unverified'
        ? saved.version
        : undefined;

  const root = await mkdtemp(join(tmpdir(), 'arsi-apply-'));
  const materialize = async (ref: string, side: string) => {
    const dir = join(root, side);
    await store.materialize(ref, dir);
    const path = resourceProject ? join(dir, 'resources') : dir;
    if (resourceProject) await mkdir(path, { recursive: true });
    return { path, artifact: ref };
  };
  try {
    const baseline = await materialize(baselineArtifact, 'baseline');
    const candidate = await materialize(candidateArtifact, 'candidate');
    if (resourceProject) {
      const source = async (artifact: string) =>
        parseFileTree(await store.readJson(artifact)).files.filter((file) =>
          file.path.startsWith('source/'),
        );
      if (
        !isDeepStrictEqual(
          await source(baseline.artifact),
          await source(candidate.artifact),
        )
      )
        throw new Error('Fixed Harness source changed before delivery');
    }
    const grants = appConfig.resourceOperations
      ? deliveryGrants(appConfig.resourceOperations)
      : undefined;
    const changes = grants
      ? resourceChanges(
          parseFileTree(await store.readJson(baseline.artifact)).files,
          parseFileTree(await store.readJson(candidate.artifact)).files,
          resourceProject,
          authored,
        )
      : undefined;
    const selection = {
      baseline: baseline.path,
      candidate: candidate.path,
      ...(grants ? { operations: grants } : {}),
      ...(options.only ? { only: options.only } : {}),
      ...(options.allowRemoval ? { allowRemoval: options.allowRemoval } : {}),
      confirm: options.confirm === true,
    };
    const adapter = nativeDelivery.getInstallation(name);
    const plan = await adapter.apply({
      target,
      ...selection,
      ...(version && (target.executable || adapter.requiresVersion)
        ? { expectedVersion: version }
        : {}),
    });

    return {
      ...(changes ? { candidateResourceChanges: changes } : {}),
      ...plan,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
export async function rollbackCandidate(
  solver: string,
  request: Destination,
  receipt: string,
  confirm: boolean,
  locked?: JsonObject,
) {
  return nativeDelivery
    .getInstallation(solver)
    .rollback(installationTarget(solver, request, locked), receipt, confirm);
}
