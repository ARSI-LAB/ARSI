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

export async function activeDirectory(
  directory: string,
  solver?: string,
  signal?: AbortSignal,
) {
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
) {
  signal?.throwIfAborted();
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
) {
  const active = await activeDirectory(directory, solver, signal);
  return active ? resourceDigest(active, solver, signal) : null;
}

// Only call for a new, disposable export directory owned by the manager.
export async function exportResources(directory: string, solver?: string) {
  const path = await activeDirectory(directory, solver);
  if (path !== directory) {
    await rm(directory, { recursive: true });
    if (path) await cp(path, directory, { recursive: true });
    else await mkdir(directory);
  }
  return path ? resourceDigest(directory, solver) : null;
}
