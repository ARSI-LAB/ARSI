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
import {
  fileEntries,
  parentDirectory,
  parseArtifactFiles,
} from '../../web/features/experiments/file-browser-model.js';
import { readAllObservationPages } from '../../web/api/read-all-pages.js';
import { route, parseRoute } from '../../web/app/routing.js';

test('file browsing uses directory segments, keeps full paths and searches outside the current directory', () => {
  const files = [
    { path: 'a/one.md', bytes: 10 },
    { path: 'a/nested/two.md', bytes: 20 },
    { path: 'ab/other.txt', bytes: 5 },
    { path: 'root.yaml', bytes: 1 },
  ];
  const before = structuredClone(files);
  assert.deepEqual(
    fileEntries(files, 'a', '').map(({ name, kind }) => ({ name, kind })),
    [
      { name: 'nested', kind: 'directory' },
      { name: 'one.md', kind: 'file' },
    ],
  );
  assert.deepEqual(
    fileEntries(files, 'a', 'OTHER').map((item) => item.path),
    ['ab/other.txt'],
  );
  assert.equal(fileEntries(files, 'missing', '').length, 0);
  assert.equal(
    fileEntries(files, '', '').find((item) => item.path === 'a')?.files,
    2,
  );
  assert.equal(parentDirectory('a/nested/two.md'), 'a/nested');
  assert.equal(parentDirectory('root.yaml'), '');
  const file = '路径/a b&?#%.md';
  const parsed = parseRoute(
    route('experiment', 'results', 'candidate', 'artifact:ref', {
      file,
      directory: parentDirectory(file),
    }),
  );
  assert.equal(parsed.file, file);
  assert.equal(parsed.directory, '路径');
  assert.equal(parsed.candidate, 'candidate');
  assert.equal(parsed.artifact, 'artifact:ref');
  assert.deepEqual(files, before);
});

test('file index assembles every API page before directory/search results are exposed', async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const files = Array.from({ length: 121 }, (_, index) => ({
    path: `folder/${index}.md`,
    bytes: index,
  }));
  const offsets: number[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://localhost');
    const offset = Number(url.searchParams.get('offset'));
    offsets.push(offset);
    return new Response(
      JSON.stringify({
        ref: 'artifact:example',
        kind: 'file-tree',
        content: null,
        unavailable: null,
        files: {
          items: files.slice(offset, offset + 100),
          total: files.length,
          nextOffset: offset === 0 ? 100 : null,
        },
      }),
    );
  };
  const page = await readAllObservationPages(
    '/example/artifacts/ref',
    parseArtifactFiles,
  );
  assert.deepEqual(offsets, [0, 100]);
  assert.equal(page.items.length, 121);
  assert.equal(fileEntries(page.items, '', '120.md')[0]?.path, 'folder/120.md');
});
