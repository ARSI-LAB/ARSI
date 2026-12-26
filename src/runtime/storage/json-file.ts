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

import { open, type FileHandle } from 'node:fs/promises';
import { constants } from 'node:buffer';
import { getManyValues, none } from 'stream-chain/defs.js';
import { jsonParser, type TokenSource } from 'stream-json/core/parser.js';
import Assembler from 'stream-json/assembler.js';
import type { JsonObject, JsonValue } from '../../contracts/index.js';
import { json } from '../../shared/json.js';

// Strings are immutable. Snapshot the containers before asynchronous writes without
// copying hundreds of MiB of evidence text through structuredClone.
export function snapshotJson(value: JsonObject): JsonObject;
export function snapshotJson(value: JsonValue): JsonValue;
export function snapshotJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(snapshotJson);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, snapshotJson(child)]),
  );
}

async function parseLargeFile(file: FileHandle): Promise<unknown> {
  const assembler = new Assembler();
  // The tokenizer accepts the stream-chain flush sentinel at EOF in addition to text.
  const parse = jsonParser({
    streamValues: false,
    packStrings: false,
    maxPackedLength: constants.MAX_STRING_LENGTH,
  }) as (chunk: string | typeof none) => ReturnType<TokenSource>;
  const parts: string[] = [];
  const consume = (chunk: string | typeof none) => {
    const batch = parse(chunk);
    if (batch === none) return;
    // Compact each input block. Keeping every escaped fragment until the end of
    // a multi-MiB trace would retain millions of tiny strings.
    const fragments: string[] = [];
    for (const token of getManyValues(batch)) {
      if (token.name === 'stringChunk') fragments.push(token.value);
      else if (token.name === 'endString') {
        parts.push(fragments.join(''));
        assembler.consume({ name: 'stringValue', value: parts.join('') });
        parts.length = fragments.length = 0;
      } else if (token.name !== 'startString') assembler.consume(token);
    }
    if (fragments.length) parts.push(fragments.join(''));
  };
  const input = file.createReadStream({ autoClose: false, encoding: 'utf8' });
  for await (const chunk of input) consume(chunk);
  consume(none);
  if (!assembler.done) throw new Error('Incomplete stored JSON');
  return assembler.current;
}

export class ArtifactSizeError extends Error {}

/** The file tree or evidence map may exceed V8's string limit in aggregate. */
export async function readStoredJson(
  path: string,
  maxBytes?: number,
): Promise<JsonValue> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (maxBytes !== undefined && size > maxBytes)
      throw new ArtifactSizeError('Artifact exceeds the dashboard size limit');
    const value: unknown =
      size < 8 * 1024 * 1024
        ? JSON.parse(await file.readFile('utf8'))
        : await parseLargeFile(file);
    json(value);
    return value;
  } finally {
    await file.close();
  }
}
