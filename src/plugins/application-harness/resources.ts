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
