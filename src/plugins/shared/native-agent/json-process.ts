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
  AgentObservation,
  AgentProcessLauncher,
} from '../../../contracts/index.js';
import { nativeAgentCommand } from './executable.js';

export async function runNativeJsonProcess(
  executable: string,
  args: string[],
  input: string,
  onLine: (line: string) => void,
  launch: AgentProcessLauncher,
  options: {
    record: (event: AgentObservation) => void;
    taskMessage?: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<void> {
  const command = await nativeAgentCommand(executable);
  options.record({
    runId: 'main',
    event: {
      type: 'task.submitted',
      text: options.taskMessage ?? input,
    },
  });
  await launch(
    {
      executable: command.command,
      args: [...command.args, ...args],
      input,
      ...(options.env ? { env: options.env } : {}),
    },
    onLine,
  );
}
