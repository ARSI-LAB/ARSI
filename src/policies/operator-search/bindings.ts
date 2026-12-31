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

import { defineBindings, type JsonObject } from 'arsi/policy';

export default function bindings({
  application,
}: {
  application?: { plugin: string; config: Record<string, unknown> };
}): JsonObject {
  const directory =
    application?.plugin === 'application.kernel' &&
    application.config.format === 'ascendc'
      ? './prompts-ascendc'
      : './prompts-triton';
  return defineBindings({
    proposer: { config: { promptsDirectory: directory } },
    summarizer: { config: { promptFile: `${directory}/summarize.md` } },
  });
}
