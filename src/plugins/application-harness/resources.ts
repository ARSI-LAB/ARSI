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

import { cp, rm, mkdir } from 'node:fs/promises';
import {
  resolveSolverResources,
  inspectHarnessResources,
  readSkillSnapshot,
  solverCapabilities,
  solverResourceFormat,
} from 'arsi-evaluator';
import { checkHarnessInventory } from '../shared/harness-inventory.js';
import {
  canonicalDirectoryDigest,
  type DirectoryResourceContract,
} from './directory-contract.js';

export async function activeDirectory(
  directory: string,
  solver?: string,
  signal?: AbortSignal,
  resourceContract?: DirectoryResourceContract,
) {
  if (resourceContract) {
    await checkHarnessInventory(directory, signal);
    return directory;
  }
  if (!solver || !solverCapabilities(solver).activation.length) {
    await checkHarnessInventory(directory, signal);
    return directory;
  }
  return (
    await resolveSolverResources(
      solver,
      { path: directory },
      directory,
      {},
      signal,
      undefined,
      checkHarnessInventory,
    )
  ).path;
}

// Both SDK resource formats use the selected Solver's own validation and identity.
async function resourceDigest(
  path: string,
  solver?: string,
  signal?: AbortSignal,
  resourceContract?: DirectoryResourceContract,
) {
  signal?.throwIfAborted();
  if (resourceContract)
    return canonicalDirectoryDigest(path, undefined, signal);
  const tree = solver && solverCapabilities(solver).resourceTree;
  if (tree) return (await inspectHarnessResources(path, tree)).digest;
  const snapshot = await readSkillSnapshot(path, signal);
  if (solver) solverResourceFormat.validateSnapshot(snapshot, solver);
  return snapshot.digest;
}

export async function candidateResourceDigest(
  directory: string,
  solver?: string,
  signal?: AbortSignal,
  resourceContract?: DirectoryResourceContract,
) {
  const active = await activeDirectory(
    directory,
    solver,
    signal,
    resourceContract,
  );
  return active
    ? resourceDigest(active, solver, signal, resourceContract)
    : null;
}

// Only call for a new, disposable export directory owned by the manager.
export async function exportResources(
  directory: string,
  solver?: string,
  resourceContract?: DirectoryResourceContract,
) {
  const path = await activeDirectory(
    directory,
    solver,
    undefined,
    resourceContract,
  );
  if (path !== directory) {
    await rm(directory, { recursive: true });
    if (path) await cp(path, directory, { recursive: true });
    else await mkdir(directory);
  }
  return path
    ? resourceDigest(directory, solver, undefined, resourceContract)
    : null;
}
