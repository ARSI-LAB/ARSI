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

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'office-base';
export const inject = ['systemPrompt'];

export function apply(ctx) {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const instruction = readFileSync(
    join(root, 'prompts/office-discipline.md'),
    'utf8',
  );
  const skillsRoot = join(root, 'skills');
  const skills = readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) =>
      readFileSync(join(skillsRoot, entry.name, 'SKILL.md'), 'utf8'),
    );
  ctx.systemPrompt.section({
    name: 'office:instructions',
    order: 3300,
    interpolate: false,
    text: [instruction, ...skills].join('\n\n'),
  });
}
