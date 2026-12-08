import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { recoverSnapshotPublication } from './snapshot-publication.js';
import { lock } from 'proper-lockfile';
import type { FactStore } from '../../contracts/index.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { isWatchdogActive } from '../manager/execution-lock.js';
import {
  readExperimentCleanupState,
  readExperimentRecord,
} from '../manager/records.js';

/** Short cross-process gate covering ownership establishment and source application. */
export interface ResourceGate {
  assertOwned(): void;
  release(): Promise<void>;
}
export async function acquireResourceGate(
  directory: string,
): Promise<ResourceGate> {
  await mkdir(directory, { recursive: true });
  let compromised: Error | undefined;
  const release = await lock(join(directory, 'resource-application'), {
    realpath: false,
    stale: 60000,
    update: 10000,
    retries: { retries: 30, minTimeout: 20, maxTimeout: 100 },
    onCompromised(error) {
      compromised = error;
    },
  });
  const gate = {
    assertOwned() {
      if (compromised) throw compromised;
    },
    release,
  };
  try {
    await recoverSnapshotPublication(directory, gate);
    return gate;
  } catch (error) {
    await release();
    throw error;
  }
}

/** Called while holding the gate. Unsettled workers and cleanup still require recovery. */
export async function blockingExperiments(
  directory: string,
  facts: FactStore,
): Promise<string[]> {
  const owners = new Set<string>();
  const cleanupOwners = new Set<string>();
  // A supervised run owns its sources across worker replacement and diagnosis.
  for (const kind of ['locks', 'watchdogs']) {
    try {
      for (const entry of await readdir(join(directory, kind))) {
        if (!entry.endsWith('.lock')) continue;
        const id = entry.slice(0, -5);
        if (kind === 'watchdogs' && !(await isWatchdogActive(directory, id))) {
          const record = await optionalFact(facts, 'experiments', id);
          if (
            record?.id === id &&
            readExperimentRecord(record).status !== 'running'
          )
            continue;
        }
        owners.add(id);
      }
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      )
        throw error;
    }
  }
  for (const record of await facts.list('experiments')) {
    if (typeof record.id === 'string') cleanupOwners.add(record.id);
    if (record.status === 'running') {
      if (typeof record.id !== 'string')
        throw new Error(
          'Unresolved experiment ownership; recover experiments before applying',
        );
      owners.add(record.id);
    }
  }
  for (const record of await facts.list('cleanup')) {
    if (typeof record.experimentId === 'string')
      cleanupOwners.add(record.experimentId);
    else owners.add('unknown-cleanup-owner');
  }
  for (const id of cleanupOwners) {
    // list() omits fact keys, and instance diagnostics share experimentId.
    // Re-read the authoritative experiment key instead of trusting those diagnostics.
    const state = await readExperimentCleanupState(facts, id);
    if (state === 'unresolved' || state === 'invalid') owners.add(id);
  }
  return [...owners].sort();
}
