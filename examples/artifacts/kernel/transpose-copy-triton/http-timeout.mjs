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

import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const recipe = parse(
  readFileSync(new URL('./recipe.search.yaml', import.meta.url), 'utf8'),
);
// Use the HTTP dispatcher from the same pinned SDK that sends the model requests.
const { configureHttpDispatcher } = await import(
  new URL(
    './core/http-dispatcher.js',
    import.meta.resolve('@earendil-works/pi-coding-agent'),
  )
);
configureHttpDispatcher(recipe.bindings.agent.config.timeoutMs);
