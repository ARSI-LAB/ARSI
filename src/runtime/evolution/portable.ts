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

/** A pending proposal has not been activated and must never be exported as current. */
export async function exportActiveStrategy(
  experimentId: string,
  directory: string,
  records: Pick<FactStore, 'read'>,
  artifacts: ArtifactStore,
): Promise<JsonObject> {
  const definition = await records.read('definitions', experimentId);
  const origin = object(definition.strategyOrigin, 'Locked Strategy');
  const checkpoint = await optionalFact(records, 'checkpoints', experimentId);
  const active = checkpoint?.active ? object(checkpoint.active) : undefined;
  const ref = string(
    active?.sourceRef ?? origin.manifestRef,
    'Strategy source reference',
  );
  const manifest = object(await artifacts.readJson(ref));
  if (manifest.revision !== (active?.revision ?? origin.revision))
    throw new Error(
      'Saved Strategy revision does not match the committed revision',
    );
  return exportStrategyDirectory(
    { manifest, request: string(origin.request) },
    directory,
  );
}
