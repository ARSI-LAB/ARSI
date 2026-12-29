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

import type {
  ArtifactStore,
  FactStore,
  JsonObject,
} from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { exportStrategyDirectory } from '../loaders/strategy-files.js';

/** Only a sealed manifest owned by the selected experiment can be exported. */
async function catalog(experimentId: string, records: Pick<FactStore, 'read'>) {
  const definition = await optionalFact(records, 'definitions', experimentId);
  if (!definition?.strategyOrigin) return;
  const origin = object(definition.strategyOrigin, 'Locked Strategy');
  const saved = await optionalFact(records, 'checkpoints', experimentId);
  const head = saved?.schemaVersion === 'rsi.strategy-head/v1' ? saved : null;
  const active = head?.active ? object(head.active) : undefined;
  const pending = head?.pending ? object(head.pending) : undefined;
  const current = string(active?.revision ?? origin.revision);
  const references = new Map<string, string>();
  function include(entry: JsonObject) {
    if (typeof entry.sourceRef === 'string')
      references.set(string(entry.revision), entry.sourceRef);
  }
  references.set(string(origin.revision), string(origin.manifestRef));
  for (const decision of Object.values(object(head?.decisions ?? {})))
    include(object(decision));
  if (head?.previous) include(object(head.previous));
  if (pending) include(pending);
  if (active) include(active);
  return { references, current, pending: pending?.revision, origin };
}

/** Expose identities without publishing artifact locations or private checkpoint state. */
export async function listStrategyRevisions(
  experimentId: string,
  records: Pick<FactStore, 'read'>,
): Promise<JsonObject[]> {
  const saved = await catalog(experimentId, records);
  if (!saved) return [];
  return [...saved.references.keys()].map((revisionID) => ({
    experimentId,
    revisionID,
    kind: 'strategy',
    initial: revisionID === saved.origin.revision,
    active: revisionID === saved.current,
    pending: revisionID === saved.pending,
  }));
}

export async function exportSavedStrategy(
  experimentId: string,
  directory: string,
  records: Pick<FactStore, 'read'>,
  artifacts: ArtifactStore,
  revision?: string,
): Promise<JsonObject> {
  const saved = await catalog(experimentId, records);
  if (!saved) throw new Error('Experiment has no saved TypeScript Strategy');
  const selected = revision ?? saved.current;
  const ref = saved.references.get(selected);
  if (!ref)
    throw new Error(
      'Unknown Strategy revision in experiment ' +
        experimentId +
        ': ' +
        selected,
    );
  const manifest = object(await artifacts.readJson(ref));
  if (manifest.revision !== selected)
    throw new Error(
      'Saved Strategy revision does not match the requested revision',
    );
  return exportStrategyDirectory(
    { manifest, request: string(saved.origin.request) },
    directory,
  );
}
