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

import { profile as claudecode } from './claudecode/index.js';
import { profile as codebuddy } from './codebuddy/index.js';
import { profile as custom } from './custom/index.js';
import { profile as deepagents } from './deepagents/index.js';
import { profile as dsh } from './dsh/index.js';
import { profile as hermes } from './hermes/index.js';
import { profile as jiuwenswarm } from './jiuwenswarm/index.js';
import { profile as kimicode } from './kimicode/index.js';
import { profile as minimaxcode } from './minimaxcode/index.js';
import { profile as opencode } from './opencode/index.js';
import { profile as pi } from './pi/index.js';
import { profile as qwencode } from './qwencode/index.js';
import { profile as trae } from './trae/index.js';
import { profile as zcode } from './zcode/index.js';
import { profile as codex } from './codex/index.js';
import { solverCapabilities } from 'arsi-evaluator';
import type { Installation } from './adapter.js';
const homes: Record<string, Installation> = {
  claudecode,
  codebuddy,
  custom,
  deepagents,
  dsh,
  hermes,
  jiuwenswarm,
  kimicode,
  minimaxcode,
  opencode,
  pi,
  qwencode,
  trae,
  zcode,
  codex,
  simpleagent: pi,
};
export function installation(solver: string) {
  const caps = solverCapabilities(solver);
  const profile = Object.hasOwn(homes, solver) ? homes[solver] : undefined;
  return {
    ...caps,
    profile,
    homeDirectories: profile?.directories ?? {},
    homeFiles: { ...profile?.files, instructions: caps.instructions },
  };
}
