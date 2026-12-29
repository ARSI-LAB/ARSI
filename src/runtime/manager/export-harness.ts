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

import { mkdir, writeFile, rm } from 'node:fs/promises';
import {
  exportHarnessReplay,
  harnessBinding,
} from '../../plugins/shared/evaluator-adapter/harness-runtime.js';
import { exportCandidate, exportCandidateTree } from '../builtins.js';
import { join, resolve } from 'node:path';
import type { JsonObject } from '../../contracts/index.js';
import type { Manager } from './index.js';
import { object, string, strings } from '../../shared/json.js';
import { parseFileTree } from '../../contracts/index.js';

export function authoredProposal(recipe: JsonObject) {
  return (
    object(object(object(recipe.bindings).proposer ?? {}).config ?? {})
      .delivery === 'authored'
  );
}

export function selectedCandidate(
  record: JsonObject,
  explicit?: string,
): string {
  if (explicit !== undefined) return explicit;
  const output = object(record.output);
  return string(
    output.candidateRef ?? output.bestCandidateRef,
    'selected candidate',
  );
}

// Only reuse the comparison that selected this candidate, never a held-out
// test or an unrelated candidate's most recent evaluation.
async function selectionTasks(
  manager: Manager,
  id: string,
  record: JsonObject,
  candidate: string,
): Promise<string[]> {
  if (!record.output) return [];
  const output = object(record.output);
  if (candidate !== (output.candidateRef ?? output.bestCandidateRef)) return [];
  if (!output.measurementRef) return strings(output.selectionTaskIds ?? []);
  const ref = string(output.measurementRef);
  const measurement = await manager.records(id).read('measurements', ref);
  if (
    measurement.experimentId !== id ||
    measurement.ref !== ref ||
    measurement.candidateRef !== candidate
  )
    throw new Error('Selected measurement identity mismatch');
  const profile = object(measurement.profile);
  if (profile.schemaId !== 'measurement.agentbench/v1') return [];
  const data = object(
    await manager.artifactsFor(id).readJson(string(profile.artifactRef)),
  );
  return strings(data.requestedTaskIds);
}

/** Materialize only a candidate registered in this experiment, never an attempt workspace. */
export async function exportHarness(
  manager: Manager,
  id: string,
  destination: string,
  candidate?: string,
  completed?: JsonObject,
): Promise<JsonObject> {
  const record = completed ?? (await manager.get(id));
  const locked = await manager.facts.read('definitions', id);
  const recipe = object(locked.recipe);
  const app = object(recipe.application);
  const tree = app.plugin === 'application.files';
  if (app.plugin !== 'application.harness' && !tree)
    throw new Error('Expected a Harness or Tree experiment');
  const ref = selectedCandidate(record, candidate);
  const facts = await manager.records(id).read('candidates', ref);
  if (facts.experimentId !== id || facts.ref !== ref)
    throw new Error('Candidate identity mismatch');
  const artifact = string(facts.artifactRef);
  const store = manager.artifactsFor(id);
  const binding = tree ? undefined : harnessBinding(structuredClone(recipe));
  const root = resolve(destination);
  await mkdir(root, { mode: 0o700 });
  try {
    const originalTree = async () => {
      const initial = string(object(record.application).initialCandidateRef);
      const baseline = await manager.records(id).read('candidates', initial);
      if (baseline.experimentId !== id || baseline.ref !== initial)
        throw new Error('Baseline identity mismatch');
      const original = parseFileTree(
        await store.readJson(string(baseline.artifactRef)),
      );
      return { initial, original };
    };
    const { initial, original } = await originalTree();
    const authored = authoredProposal(recipe);
    const { execution, receipt: delivery } = tree
      ? await exportCandidateTree({
          store,
          root,
          artifact,
          original: original.files,
          authored,
        })
      : await exportCandidate({
          store,
          root,
          artifact,
          initial,
          original,
          config: object(app.config),
          runtime: binding?.runtime ?? {},
          authored,
        });
    const evaluatorSha256 = binding
      ? await exportHarnessReplay(
          binding,
          root,
          execution,
          locked.program ? object(locked.program) : undefined,
          await selectionTasks(manager, id, record, ref),
        )
      : undefined;
    const receipt = {
      ...delivery,
      ...(evaluatorSha256 ? { evaluatorSha256 } : {}),
      candidateRef: ref,
      artifactRef: artifact,
    };
    await writeFile(
      join(root, 'candidate.json'),
      JSON.stringify(receipt, null, 2) + '\n',
      { flag: 'wx' },
    );
    return receipt;
  } catch (error) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
}

// Use the same immutable candidate, replay projection and copy semantics as
// an explicit export. A user-owned result must never be replaced on resume.
export async function saveHarnessResult(
  manager: Manager,
  id: string,
  record: JsonObject,
): Promise<JsonObject | undefined> {
  const output = record.output;
  if (!output || typeof output !== 'object' || Array.isArray(output)) return;
  const directory = join(manager.directory, 'experiments', id, 'result');
  const deliver = async (destination: string, ref: string) => {
    const receipt = await exportHarness(manager, id, destination, ref, record);
    const source =
      receipt.source === undefined || receipt.source === null
        ? null
        : object(receipt.source);
    const patch =
      source?.patch === undefined || source?.patch === null
        ? null
        : object(source.patch);
    return {
      directory: destination,
      candidateRef: ref,
      resourceChanges: receipt.resourceChanges ?? receipt.fileChanges ?? [],
      sourceChanges: patch?.paths === undefined ? [] : strings(patch.paths),
    };
  };
  if (output.candidateRef || output.bestCandidateRef)
    return deliver(directory, selectedCandidate(record));
  if (!Array.isArray(output.deliveries) || !output.deliveries.length) return;
  const selected = [
    ...new Set(
      output.deliveries.map((item) => string(object(item).candidateRef)),
    ),
  ];
  await mkdir(directory, { mode: 0o700 });
  try {
    const candidates = [];
    for (const ref of selected)
      candidates.push(
        await deliver(
          join(directory, 'candidate-' + (candidates.length + 1)),
          ref,
        ),
      );
    await writeFile(
      join(directory, 'deliveries.json'),
      JSON.stringify({ candidates, deliveries: output.deliveries }, null, 2) +
        '\n',
      { flag: 'wx' },
    );
    return { directory, candidates };
  } catch (error) {
    await rm(directory, { force: true, recursive: true });
    throw error;
  }
}
