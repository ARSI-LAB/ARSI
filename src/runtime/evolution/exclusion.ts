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

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { recoverSnapshotPublication } from './snapshot-publication.js';
import { lock } from 'proper-lockfile';
import type { FactStore } from '../../contracts/index.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { FileFacts } from '../storage/index.js';
import { experimentLocks } from '../manager/execution-lock.js';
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
  // A previous runtime can release its execution lock before external cleanup
  // is confirmed. Check only its safety receipts, never import legacy history.
  const legacy = new FileFacts(join(directory, 'facts'));
  await checkCleanup(legacy, new Set(), owners);
  for await (const { id, blocksApply } of experimentLocks(directory)) {
    if (blocksApply) {
      owners.add(id);
      continue;
    }
    // list() omits fact keys. Check any recorded owner against the lock ID.
    const record = await optionalFact(facts, 'experiments', id);
    if (
      record &&
      (record.id !== id || readExperimentRecord(record).status === 'running')
    )
      owners.add(id);
    cleanupOwners.add(id);
  }
  for (const record of await facts.list('experiments')) {
    if (typeof record.id === 'string') cleanupOwners.add(record.id);
    if (readExperimentRecord(record).status === 'running') {
      if (typeof record.id !== 'string')
        throw new Error(
          'Unresolved experiment ownership; recover experiments before applying',
        );
      owners.add(record.id);
    }
  }
  await checkCleanup(facts, cleanupOwners, owners);
  return [...owners].sort();
}

async function checkCleanup(
  facts: FactStore,
  cleanupOwners: Set<string>,
  owners: Set<string>,
): Promise<void> {
  for (const record of await facts.list('cleanup')) {
    if (typeof record.experimentId === 'string')
      cleanupOwners.add(record.experimentId);
    else owners.add('unknown-cleanup-owner');
  }
  for (const id of cleanupOwners) {
    // list() omits fact keys. Re-read the authoritative experiment key.
    const state = await readExperimentCleanupState(facts, id);
    if (state === 'unresolved' || state === 'invalid') owners.add(id);
  }
}
