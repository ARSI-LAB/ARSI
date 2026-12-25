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

import type { Logger } from '@logtape/logtape';

/** Update a running call's terminal status without producing a log line. */
export function reportTaskProgress(
  logger: Logger,
  id: string,
  detail: string,
): void {
  logger.debug('{detail}', {
    detail,
    activeTask: { id, detail },
    progressOnly: true,
  });
}

/** Record a stage transition and present it on the running call. */
export function reportTaskPhase(
  logger: Logger,
  { callId }: { callId?: string },
  detail: string,
): void {
  if (!callId) return;
  logger.debug('{detail}', { callId, detail });
  reportTaskProgress(logger, callId, detail);
}
