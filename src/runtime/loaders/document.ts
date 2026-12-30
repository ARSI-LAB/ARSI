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
import { dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { directSourcePath, privateFile } from './strategy-files.js';
import { parseDocument } from 'yaml';
import type { JsonValue } from '../../contracts/index.js';
import { object } from '../../shared/json.js';

export async function readPolicyDocument(
  path: string,
  stack: string[] = [],
  origins?: Map<string, string>,
  root = dirname(resolve(path)),
): Promise<JsonValue> {
  const absolute = resolve(path);
  const local = relative(root, absolute);
  if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep))
    throw new Error('Metadata reference outside selected Strategy sources');
  if (local.split(sep).some(privateFile))
    throw new Error('Private file in Strategy metadata');
  if (!(await directSourcePath(absolute)))
    throw new Error(
      'Metadata reference outside Strategy or through a symbolic link',
    );
  if (stack.includes(absolute) || stack.length >= 32)
    throw new Error(`Cyclic or deep document reference ${path}`);
  const parsed = parseDocument(await readFile(absolute, 'utf8'), {
    uniqueKeys: true,
  });
  if (parsed.errors.length)
    throw new Error(parsed.errors.map((e) => e.message).join('; '));
  const value: unknown = parsed.toJS({ maxAliasCount: 0 });
  const data = object(value, absolute);
  async function expand(
    value: JsonValue,
    position: string,
  ): Promise<JsonValue> {
    origins?.set(position, dirname(absolute));
    if (Array.isArray(value))
      return Promise.all(
        value.map((entry, i) => expand(entry, position + '/' + i)),
      );
    if (value && typeof value === 'object') {
      if (typeof value.$ref === 'string') {
        if (Object.keys(value).length !== 1)
          throw new Error(`$ref must be sole field in ${absolute}`);
        const [file, pointer] = value.$ref.split('#');
        if (!file || /^[a-z]+:/i.test(file))
          throw new Error(
            `Only local file schema refs are supported: ${value.$ref}`,
          );
        const referencedOrigins = origins && new Map<string, string>();
        let target = await readPolicyDocument(
          resolve(dirname(absolute), file),
          [...stack, absolute],
          referencedOrigins,
          root,
        );
        if (pointer) {
          for (const key of pointer.replace(/^\//, '').split('/'))
            target =
              object(target)[key.replaceAll('~1', '/').replaceAll('~0', '~')]!;
        }
        if (referencedOrigins) {
          const prefix = pointer ?? '';
          for (const [source, directory] of referencedOrigins)
            if (source === prefix || source.startsWith(prefix + '/'))
              origins!.set(position + source.slice(prefix.length), directory);
        }
        return target;
      }
      const entries = await Promise.all(
        Object.entries(value).map(
          async ([key, child]) =>
            [
              key,
              await expand(
                child,
                position +
                  '/' +
                  key.replaceAll('~', '~0').replaceAll('/', '~1'),
              ),
            ] as const,
        ),
      );
      return Object.fromEntries(entries);
    }
    return value;
  }
  return expand(data, '');
}
