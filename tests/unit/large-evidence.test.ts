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

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonical,
  canonicalChunks,
  digest,
  sameJson,
} from '../../src/shared/json.js';
import { readStoredJson } from '../../src/runtime/storage/json-file.js';
import {
  ArtifactSizeError,
  FileArtifacts,
  FileFacts,
} from '../../src/runtime/storage/index.js';
import { ExperimentFiles } from '../../src/runtime/storage/experiments.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');

test('canonical chunks preserve ordering, escaping and digest across Unicode boundaries', () => {
  const text = 'x'.repeat(65535) + '🌍\\\n"中文\ud800'.repeat(9000);
  const value = { z: [text, -0, 1e-8, null, true], a: { 2: 'b', 10: 'a' } };
  const expected =
    '{"a":{"10":"a","2":"b"},"z":' + JSON.stringify(value.z) + '}';
  assert.equal(canonical(value), expected);
  const parts = Array.from(canonicalChunks(value));
  assert.ok(parts.length > 1);
  assert.equal(
    Buffer.concat(parts.map((x) => Buffer.from(x))).toString(),
    expected,
  );
  assert.equal(digest(value), hash(expected));
  assert.equal(sameJson(value, JSON.parse(expected)), true);
  assert.equal(sameJson(value, { ...value, z: [text + '!'] }), false);
  assert.throws(() => digest({ invalid: Infinity }), /finite JSON/);
  assert.throws(() => digest(JSON.parse('{"__proto__":null}')), /Forbidden/);
});

test('large evidence survives immutable publication, recovery and file tree materialization', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-large-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = {
    'context/evolution/1.txt': 'x'.repeat(4 * 1024 * 1024) + '中文🌍',
    'context/evolution/2.txt': '\\\"\n\t1234'.repeat(700000),
  };
  const original = { ...files };
  const data = { experimentId: 'id', files, view: 'evolution-observations/v1' };
  const bytes = JSON.stringify(data);
  const key = 'evidence-' + hash(bytes);
  const journal = new ExperimentFiles(dir, 'id');
  const pending = journal.write('evidence-views', key, data);
  files['context/evolution/1.txt'] = 'modified after write started';
  await pending;
  const reopened = new ExperimentFiles(dir, 'id');
  const snapshot = await reopened.read('evidence-views', key);
  assert.deepEqual(snapshot.files, original);
  assert.equal(digest(snapshot), hash(bytes));
  await reopened.write('evidence-views', key, snapshot);
  await assert.rejects(
    reopened.write('evidence-views', key, data),
    /Immutable/,
  );
  const facts = new FileFacts(join(dir, 'facts'));
  await facts.write('evidence-views', key, snapshot);
  assert.deepEqual(await facts.read('evidence-views', key), snapshot);
  const store = new FileArtifacts(join(dir, 'artifacts'));
  const tree = {
    files: Object.entries(original).map(([path, content]) => ({
      base64: Buffer.from(content).toString('base64'),
      mode: 420,
      path,
    })),
    kind: 'file-tree',
  };
  const expected = JSON.stringify(tree);
  const writing = store.putJson(tree);
  tree.files[0].path = 'changed';
  const ref = await writing;
  assert.equal(ref, 'artifact:' + hash(expected));
  await assert.rejects(store.readJson(ref, 100), ArtifactSizeError);
  assert.equal(await store.putJson(JSON.parse(expected)), ref);
  const workspace = join(dir, 'workspace');
  await store.materialize(ref, workspace);
  for (const [path, content] of Object.entries(original)) {
    assert.equal(await readFile(join(workspace, path), 'utf8'), content);
  }
  const path = join(dir, 'artifacts', ref.slice(9) + '.json');
  await writeFile(path, expected.slice(0, -1));
  await assert.rejects(store.readJson(ref));
  await writeFile(path, expected.replace('file-tree', 'bad-tree'));
  await assert.rejects(store.readJson(ref), /digest mismatch/);
  assert.deepEqual(await readdir(join(dir, 'artifacts')), [
    ref.slice(9) + '.json',
  ]);
});

test('chunked reads preserve leading text within blocks and numeric object keys and reject forbidden fields', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-blocks-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'data.json');
  const start = '{"10":{"a":"';
  const fill = 'x'.repeat(8 * 1024 * 1024 - start.length);
  const input = start + fill + '\uFEFFabc"},"2":{"b":1,"z":2}}';
  await writeFile(path, input);
  assert.equal(digest(await readStoredJson(path)), hash(input));
  const numbered = start + fill.slice(8) + '"},"2":{"m":1}}';
  await writeFile(path, numbered);
  assert.equal(digest(await readStoredJson(path)), hash(numbered));
  await writeFile(path, start + fill + '"},"__proto__":null}');
  await assert.rejects(readStoredJson(path), /Forbidden/);
});
