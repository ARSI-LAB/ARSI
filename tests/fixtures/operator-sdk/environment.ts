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

import { after, before } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** Keep SDK tests independent of the developer's network configuration. */
export function useOperatorSdkTestEnvironment(): void {
  let directory: string | undefined;
  let previous: string | undefined;
  before(async () => {
    previous = process.env.EVALUATOR_NETWORK_CONFIG;
    directory = await mkdtemp(join(tmpdir(), 'rsi-operator-sdk-environment-'));
    const network = join(directory, 'network.yaml');
    await writeFile(network, '{}\n');
    process.env.EVALUATOR_NETWORK_CONFIG = network;
  });
  after(async () => {
    if (previous === undefined) delete process.env.EVALUATOR_NETWORK_CONFIG;
    else process.env.EVALUATOR_NETWORK_CONFIG = previous;
    if (directory) await rm(directory, { recursive: true, force: true });
  });
}
