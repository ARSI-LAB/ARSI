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

import type { JsonObject } from '../../../contracts/index.js';
import type { Manager } from '../../../runtime/manager/index.js';
import {
  currentPreparedRunId,
  setRunLogRedactor,
  showsCargoRunDetails,
} from '../logging/index.js';
import {
  createResumeReport,
  reportRunSummary,
  watchTraining,
} from './report.js';

interface ExecuteRunOptions {
  native?: import('../../../runtime/loaders/native-inputs.js').NativeOptions;
  allowNativeAuthInDocker?: boolean;
  id?: string;
  resume: boolean;
  replaceStrategy?: string;
  signal: AbortSignal;
  logging: boolean;
}

export async function executeRun(
  manager: Manager,
  recipePath: string,
  {
    id,
    resume,
    replaceStrategy,
    signal,
    logging,
    allowNativeAuthInDocker,
    native,
  }: ExecuteRunOptions,
): Promise<JsonObject> {
  const showDetails = showsCargoRunDetails();
  const options = {
    ...(native ? { native } : {}),
    ...(allowNativeAuthInDocker && { allowNativeAuthInDocker }),
    id,
    resume,
    ...(replaceStrategy ? { replaceStrategy } : {}),
    signal,
    ...(logging && { onLogRedactor: setRunLogRedactor }),
  };
  if (!showDetails) return manager.run(recipePath, options);

  const finishTraining = watchTraining(manager);
  const replay = resume ? createResumeReport(manager) : undefined;
  let finished: JsonObject | undefined;
  try {
    finished = await manager.run(recipePath, {
      ...options,
      ...(replay && { onReusedCalls: replay.onReusedCalls }),
    });
    replay?.restoreCompleted(finished);
    return finished;
  } finally {
    if (replay) await replay.finish();
    await finishTraining();
    const experimentId =
      typeof finished?.id === 'string' ? finished.id : currentPreparedRunId();
    if (experimentId)
      await reportRunSummary(manager, experimentId, finished).catch(() => {});
  }
}
