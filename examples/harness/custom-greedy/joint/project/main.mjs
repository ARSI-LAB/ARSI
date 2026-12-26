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

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { selectRequest } from './built-context.mjs';

const skills =
  process.env.ARSI_SKILLS_DIR ??
  join(import.meta.dirname, '../resources/skills');
const skill = await readFile(join(skills, 'calculator/SKILL.md'), 'utf8');
const tool = /^Tool: (sum|multiply)$/m.exec(skill)?.[1];
if (!tool) throw new Error('Missing calculator tool directive');

const tools = { sum: (a, b) => a + b, multiply: (a, b) => a * b };
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const args = selectRequest(prompt);
if (!args) throw new Error('Expected a request in the form X times Y');
const answer = tools[tool](...args);
const options = [...prompt.matchAll(/([ABCD])\)\s*(\d+)/g)];
const choice = options.find((match) => Number(match[2]) === answer);
console.log(
  options.length
    ? 'Answer: ' + (choice?.[1] ?? 'unknown')
    : JSON.stringify({ tool, args, answer }),
);
