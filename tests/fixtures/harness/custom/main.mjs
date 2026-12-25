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

// CustomSolver supplies paths during evaluation. A standalone export uses the sibling directory.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '../resources');
const {
  ARSI_NATIVE_CONFIG = join(root, 'native/config.json'),
  ARSI_SKILLS_DIR = join(root, 'skills'),
  ARSI_PLUGINS_DIR = join(root, 'plugins'),
} = process.env;
const { operation } = JSON.parse(readFileSync(ARSI_NATIVE_CONFIG, 'utf8'));
for (const name of ['format', 'product']) {
  const text = readFileSync(join(ARSI_SKILLS_DIR, name, 'SKILL.md'), 'utf8');
  if (!text.includes('Check ' + name))
    throw new Error('Missing or changed Skill: ' + name);
}
const { [operation]: calculate } = await import(
  pathToFileURL(join(ARSI_PLUGINS_DIR, 'arithmetic/index.mjs'))
);
const prompt = readFileSync(0, 'utf8');
const [, a, b] = /(\d+) times (\d+)/i.exec(prompt);
const answer = calculate(Number(a), Number(b));
const choice = [...prompt.matchAll(/([ABCD])\)\s*(\d+)/g)].find(
  (m) => Number(m[2]) === answer,
);
console.log('Answer: ' + (choice?.[1] ?? 'unknown'));
