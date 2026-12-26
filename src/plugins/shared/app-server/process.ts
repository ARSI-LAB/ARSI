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
  AgentProcessLauncher,
  AgentLineHandler,
} from '../../../contracts/index.js';

export async function runAppServerProcess(
  command: { executable: string; args: string[] },
  backend: string,
  input: string,
  onLine: AgentLineHandler,
  launch: AgentProcessLauncher,
  configOverrides: string[],
  options: string[],
): Promise<void> {
  const env = { ...process.env };
  if (backend === 'agent.codex' && process.platform === 'win32') {
    // A standalone process cannot use the Desktop app's package identity.
    for (const name of Object.keys(env)) {
      if (name.toUpperCase() === 'CODEX_WINDOWS_REGISTERED_CORE')
        delete env[name];
    }
  }
  await launch(
    {
      executable: command.executable,
      args: [
        ...command.args,
        ...configOverrides.flatMap((value) => ['-c', value]),
        'app-server',
        ...(backend === 'agent.trae' ? ['--stdio'] : []),
        ...options,
      ],
      env,
      input,
      interactive: true,
    },
    onLine,
  );
}
