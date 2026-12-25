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

import type { JsonObject, JsonValue } from '../../contracts/index.js';
import { canonical, object, string } from '../../shared/json.js';
import {
  secretField,
  payloadSecrets,
  redactText,
} from '../../shared/secrets.js';

function declarations(strategy: JsonObject): Map<string, JsonValue> {
  const body = object(strategy.body);
  const entries = new Map<string, JsonValue>();
  function block(steps: JsonValue | undefined, path: string): void {
    if (!Array.isArray(steps)) return;
    steps.forEach((raw, index) => {
      const {
        id,
        steps: children,
        then,
        else: otherwise,
        ...definition
      } = object(raw);
      const key = path + '/' + string(id);
      const branches: JsonObject = {};
      block(children, key);
      for (const [name, value] of Object.entries({ then, else: otherwise })) {
        if (!value) continue;
        const branch = object(value);
        if (branch.output !== undefined) branches[name] = branch.output;
        block(branch.steps, key + '/' + name);
      }
      entries.set(key, { index, ...definition, branches });
    });
  }
  if (body.source !== undefined) entries.set('policy.ts', body.source);
  else block(body.steps, 'steps');
  if (body.output !== undefined) entries.set('output', body.output);
  for (const [name, schema] of Object.entries(
    object(object(body.state_schema).properties ?? {}),
  ))
    entries.set('state.' + name, {
      schema,
      initializer: object(body.state ?? {})[name] ?? null,
    });
  for (const [name, trigger] of Object.entries(object(strategy.triggers)))
    entries.set(name + ' trigger', trigger);
  return entries;
}

/** Show which declarations changed without passing raw inputs or State to callers. */
export function strategyChanges(
  entry: JsonObject,
  parent?: JsonObject,
): JsonObject[] {
  if (!entry.strategy || !parent?.strategy) return [];
  const before = declarations(object(parent.strategy)),
    after = declarations(object(entry.strategy));
  const changes: JsonObject[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(path),
      b = after.get(path);
    if (a !== undefined && b !== undefined && canonical(a) === canonical(b))
      continue;
    const action =
      a === undefined ? 'added' : b === undefined ? 'removed' : 'changed';
    const changed = { path, action };
    changes.push(
      path.endsWith(' trigger') ||
        (path.startsWith('state.') && !secretField.test(path))
        ? {
            ...changed,
            before: a ? redactText(canonical(a), payloadSecrets(a)) : null,
            after: b ? redactText(canonical(b), payloadSecrets(b)) : null,
          }
        : changed,
    );
  }
  return changes;
}
