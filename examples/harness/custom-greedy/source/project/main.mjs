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

import { multiply } from './arithmetic.mjs';
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const [, a, b] = /(\d+) times (\d+)/i.exec(prompt) ?? [];
const answer = multiply(Number(a), Number(b));
const choice = [...prompt.matchAll(/([ABCD])\)\s*(\d+)/g)].find(
  (m) => Number(m[2]) === answer,
);
console.log('Answer: ' + (choice?.[1] ?? 'unknown'));
