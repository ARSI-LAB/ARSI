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
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
  lstat,
  realpath,
  readdir,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fork } from 'node:child_process';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import type { JsonObject, FileTreeFile } from '../../src/contracts/index.js';
import { defineContract } from '../../src/contracts/index.js';
import {
  initializeEmptyApplication,
  unusedApplicationActions,
} from '../helpers/application.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';
import {
  MemoryApplication,
  RevisionApplication,
} from '../../src/runtime/evolution/application.js';
import { acquireResourceGate } from '../../src/runtime/evolution/exclusion.js';
import {
  resourcePath,
  selectedResourceFields,
  validateEditableRoots,
  validateEditableDestinations,
  resolveCoveringRoots,
  pathContains,
} from '../../src/runtime/evolution/resources.js';
import { object, string } from '../../src/shared/json.js';
const file = (path: string, value: string, mode = 0o644): FileTreeFile => ({
  path,
  mode,
  base64: Buffer.from(value).toString('base64'),
});
async function fixture() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'rsi-apply-'));
  const project = join(root, 'project'),
    directory = join(root, 'runtime'),
    instructions = join(project, 'instructions');
  await mkdir(instructions, { recursive: true });
  const facts = new FileFacts(join(directory, 'facts')),
    artifacts = new FileArtifacts(join(directory, 'artifacts'));
  const app = new RevisionApplication({
    rootDirectory: project,
    directory,
    facts,
    artifactsFor: () => artifacts,
  });
  const prefix = resourcePath('worker', '/instructions');
  const resource = {
    pointer: '/instructions',
    kind: 'directory',
    path: instructions,
    artifactPath: prefix,
  };
  const save = async (
    id: string,
    files: FileTreeFile[],
    extra: JsonObject = {},
  ): Promise<void> => {
    const resourceRef = await artifacts.putJson({ kind: 'file-tree', files });
    await facts.write('revisions', id, {
      ref: id,
      experimentId: 'experiment',
      binding: 'worker',
      policyScopeId: 'root',
      pluginRef: 'worker.agent',
      kind: id === 'revision-initial' ? 'initial' : 'generated',
      rootRef: 'revision-initial',
      parentRef: id === 'revision-initial' ? null : 'revision-initial',
      sourceResources: [resource],
      resourceRef,
      ...extra,
    });
  };
  await save('revision-initial', [file(prefix + '/original.md', 'original')]);
  return {
    root,
    project,
    directory,
    instructions,
    facts,
    artifacts,
    app,
    prefix,
    resource,
    save,
  };
}
test('configured collection resources match paths and editable roots reject all overlaps', () => {
  const schema = {
    type: 'object',
    properties: {
      skills: {
        type: 'array',
        items: { type: 'string', 'x-rsi-path': 'directory' },
      },
      prompt: { type: 'string', 'x-rsi-path': 'file' },
    },
  };
  assert.deepEqual(
    selectedResourceFields(schema, { skills: ['a', 'b'], prompt: 'p' }, [
      'skills',
    ]).map((field) => field.pointer),
    ['/skills/0', '/skills/1'],
  );
  assert.throws(
    () => selectedResourceFields(schema, { skills: [] }, ['skills']),
    /not declared/,
  );
  assert.throws(
    () =>
      validateEditableRoots([
        {
          binding: 'A',
          pointer: '/instructions',
          kind: 'directory',
          path: '/tmp/resources',
        },
        {
          binding: 'B',
          pointer: '/prompt',
          kind: 'file',
          path: '/tmp/resources/child',
        },
      ]),
    /A\/instructions.*B\/prompt/,
  );
});
test('saved versions directly overwrite owned snapshots and the initial revision restores originals', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const sibling = join(f.project, 'sibling.txt');
  await writeFile(sibling, 'untouched');
  await writeFile(join(f.instructions, 'original.md'), 'local edits');
  await f.save('revision-r1', [
    file(f.prefix + '/original.md', 'one'),
    file('bindings/other/resources/instructions/private.md', 'other binding'),
  ]);
  await f.save('revision-r3', [file(f.prefix + '/added.md', 'three')]);
  assert.equal((await f.app.list()).length, 3);
  assert.equal((await f.app.list('other')).length, 0);
  const show = await f.app.show('revision-r3');
  assert.equal(show.applicationAllowed, true);
  assert.deepEqual((show.changes as JsonObject[]).map((c) => c.action).sort(), [
    'add',
    'remove',
  ]);
  await f.app.apply('revision-r1');
  assert.equal(
    await readFile(join(f.instructions, 'original.md'), 'utf8'),
    'one',
  );
  await f.app.apply('revision-r3');
  await assert.rejects(readFile(join(f.instructions, 'original.md')), /ENOENT/);
  assert.equal(
    await readFile(join(f.instructions, 'added.md'), 'utf8'),
    'three',
  );
  assert.equal((await f.app.apply('revision-r3')).status, 'unchanged');
  await f.app.apply('revision-initial');
  assert.equal(
    await readFile(join(f.instructions, 'original.md'), 'utf8'),
    'original',
  );
  await assert.rejects(readFile(join(f.instructions, 'added.md')), /ENOENT/);
  assert.equal(await readFile(sibling, 'utf8'), 'untouched');
  await f.save('revision-empty', []);
  await f.app.apply('revision-empty');
  await assert.rejects(readFile(join(f.instructions, 'original.md')), /ENOENT/);
});
test('revision application retries replacing a temporarily busy file', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const destination = join(await realpath(f.instructions), 'original.md');
  await writeFile(destination, 'original');
  await f.save('revision-r1', [file(f.prefix + '/original.md', 'replacement')]);
  const originalRename = filesystem.rename;
  let busy = true;
  const mocked = t.mock.method(
    filesystem,
    'rename',
    async (...args: Parameters<typeof originalRename>) => {
      if (args[1] === f.instructions && busy) {
        busy = false;
        throw Object.assign(new Error('destination busy'), { code: 'EBUSY' });
      }
      await originalRename(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    assert.equal((await f.app.apply('revision-r1')).status, 'applied');
    assert.equal(await readFile(destination, 'utf8'), 'replacement');
    assert.deepEqual(await readdir(f.instructions), ['original.md']);
    assert.equal(busy, false);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});
test('snapshot name collisions follow the destination filesystem before any resource changes', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const probe = join(f.instructions, 'CaseProbe');
  await writeFile(probe, 'probe', { flag: 'wx' });
  const caseInsensitive = await lstat(join(f.instructions, 'caseprobe')).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return false;
      throw error;
    },
  );
  await rm(probe);
  t.diagnostic(
    `Destination filesystem is case-${caseInsensitive ? 'insensitive' : 'sensitive'} (${process.platform})`,
  );
  await writeFile(
    join(f.instructions, 'original.md'),
    'preserve local content',
  );
  for (const [upper, lower] of [
    ['Rules.md', 'rules.md'],
    ['new/sub/Rules.md', 'new/sub/rules.md'],
    ['Rules.md', 'rules.md/child.md'],
  ]) {
    await f.save('revision-case', [
      file(f.prefix + '/' + upper, 'upper'),
      file(f.prefix + '/' + lower, 'lower'),
    ]);
    const shown = await f.app.show('revision-case');
    assert.equal(shown.applicationAllowed, !caseInsensitive);
    if (caseInsensitive) {
      assert.match(String(shown.restrictions), /alias|collision/);
      await assert.rejects(f.app.apply('revision-case'), /alias|collision/);
      assert.deepEqual(await readdir(f.instructions), ['original.md']);
      assert.equal(
        await readFile(join(f.instructions, 'original.md'), 'utf8'),
        'preserve local content',
      );
    } else {
      await f.app.apply('revision-case');
      assert.equal(
        await readFile(join(f.instructions, upper!), 'utf8'),
        'upper',
      );
      assert.equal(
        await readFile(join(f.instructions, lower!), 'utf8'),
        'lower',
      );
      assert.equal((await f.app.apply('revision-case')).status, 'unchanged');
    }
  }
});
test('filesystem name probes clean up on I/O failure without applying resource changes', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  await writeFile(join(f.instructions, 'original.md'), 'preserve');
  await f.save('revision-probe', [
    file(f.prefix + '/a.md', 'a'),
    file(f.prefix + '/b.md', 'b'),
  ]);
  const original = filesystem.open;
  filesystem.open = async (...args) => {
    if (String(args[0]).includes('.rsi-name-check-'))
      throw new Error('injected name probe failure');
    return original(...args);
  };
  syncBuiltinESMExports();
  try {
    const shown = await f.app.show('revision-probe');
    assert.equal(shown.applicationAllowed, false);
    assert.match(String(shown.restrictions), /injected name probe failure/);
    await assert.rejects(
      f.app.apply('revision-probe'),
      /injected name probe failure/,
    );
    assert.deepEqual(await readdir(f.instructions), ['original.md']);
    assert.equal(
      await readFile(join(f.instructions, 'original.md'), 'utf8'),
      'preserve',
    );
  } finally {
    filesystem.open = original;
    syncBuiltinESMExports();
  }
  assert.equal((await f.app.apply('revision-probe')).status, 'applied');
  assert.deepEqual((await readdir(f.instructions)).sort(), ['a.md', 'b.md']);
});
test('inspection retains protected and legacy snapshots without authorizing application', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  await assert.rejects(f.app.show('revision-missing'), /Unknown revision/);
  const protectedResource = {
    ...f.resource,
    path: join(f.project, 'dist', 'instructions'),
  };
  await f.save(
    'revision-initial',
    [file(f.prefix + '/initial.md', 'snapshot')],
    { sourceResources: [protectedResource] },
  );
  const protectedShow = await f.app.show('revision-initial');
  assert.equal(protectedShow.applicationAllowed, false);
  assert.equal((protectedShow.snapshot as JsonObject[]).length, 1);
  await assert.rejects(
    f.app.apply('revision-initial'),
    /Protected destination/,
  );
  const to = join(f.project, 'exported');
  const preview = await f.app.show('revision-initial', { to });
  assert.equal(preview.applicationAllowed, true);
  assert.equal(
    (await f.app.apply('revision-initial', { to })).status,
    'applied',
  );
  assert.equal(await readFile(join(to, 'initial.md'), 'utf8'), 'snapshot');
  assert.equal(
    (await f.app.show('revision-initial', { to: join(f.project, '.git') }))
      .applicationAllowed,
    false,
  );
  const initial = await f.facts.read('revisions', 'revision-initial');
  delete initial.sourceResources;
  delete initial.rootRef;
  await f.facts.write('revisions', 'revision-legacy', {
    ...initial,
    ref: 'revision-legacy',
  });
  assert.equal(
    object((await f.app.list()).find((r) => r.revisionID === 'revision-legacy'))
      .applicationMetadata,
    false,
  );
  const legacy = await f.app.show('revision-legacy');
  assert.match(String(legacy.restrictions), /Legacy revision/);
  assert.equal((legacy.snapshot as JsonObject[]).length, 1);
});
test('all destination and snapshot validation precedes the first write', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  await writeFile(join(f.instructions, 'original.md'), 'preserve');
  const invalidSets = [
    [
      file(f.prefix + '/ok.md', 'would write'),
      file(f.prefix + '/nested', 'a'),
      file(f.prefix + '/nested/file.md', 'collision'),
    ],
    [
      file(f.prefix + '/ok.md', 'would write'),
      file(f.prefix + '/con.txt', 'reserved'),
    ],
    [
      file(f.prefix + '/ok.md', 'would write'),
      file(f.prefix + '/trailing. ', 'alias'),
    ],
    [
      file(f.prefix + '/ok.md', 'would write'),
      file(f.prefix + '/node_modules/unsafe.md', 'protected'),
    ],
  ];
  for (const files of invalidSets) {
    await f.save('revision-invalid', files);
    await assert.rejects(
      f.app.apply('revision-invalid'),
      /collision|Unsafe resource entry/,
    );
    await assert.rejects(readFile(join(f.instructions, 'ok.md')), /ENOENT/);
  }
  await f.save('revision-redirect', [], {
    sourceResources: [{ ...f.resource, path: join(f.project, 'elsewhere') }],
  });
  await assert.rejects(
    f.app.apply('revision-redirect'),
    /differs from its initial root/,
  );
  const alias = {
    ...f.resource,
    pointer: '/other',
    artifactPath: resourcePath('worker', '/other'),
    path: join(f.instructions, 'child'),
  };
  await f.save('revision-initial', [], {
    sourceResources: [f.resource, alias],
  });
  await assert.rejects(f.app.apply('revision-initial'), /Overlapping editable/);
  assert.equal(
    await readFile(join(f.instructions, 'original.md'), 'utf8'),
    'preserve',
  );
});
test(
  'Windows device namespace aliases cannot bypass destination ownership checks',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const f = await fixture();
    t.after(() => rm(f.root, { recursive: true, force: true }));
    const namespaced = '\\\\?\\' + f.instructions;
    await f.save(
      'revision-initial',
      [file(f.prefix + '/unsafe.md', 'must not write')],
      { sourceResources: [{ ...f.resource, path: namespaced }] },
    );
    const shown = await f.app.show('revision-initial');
    assert.equal(shown.applicationAllowed, false);
    assert.match(String(shown.restrictions), /namespace destination aliases/);
    await assert.rejects(
      f.app.apply('revision-initial'),
      /namespace destination aliases/,
    );
    await assert.rejects(readFile(join(f.instructions, 'unsafe.md')), /ENOENT/);
    const device = '\\\\.\\' + f.instructions;
    await f.save('revision-initial', [], {
      sourceResources: [{ ...f.resource, path: device }],
    });
    await assert.rejects(
      f.app.apply('revision-initial'),
      /namespace destination aliases/,
    );
  },
);
test(
  'existing Windows short-name aliases cannot bypass runtime-root protection or editable overlap checks',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const f = await fixture();
    t.after(() => rm(f.root, { recursive: true, force: true }));
    const canonicalRuntime = await realpath(f.directory);
    const target = join(canonicalRuntime, 'protected.md');
    await writeFile(target, 'runtime content');
    await f.save('revision-initial', [file(f.prefix, 'must not write')], {
      sourceResources: [{ ...f.resource, kind: 'file', path: target }],
    });
    assert.equal(
      (await f.app.show('revision-initial')).applicationAllowed,
      false,
    );
    await assert.rejects(
      f.app.apply('revision-initial'),
      /Protected destination/,
    );
    assert.equal(await readFile(target, 'utf8'), 'runtime content');
    await assert.rejects(
      validateEditableDestinations([
        {
          binding: 'short',
          pointer: '/instructions',
          kind: 'directory',
          path: f.instructions,
        },
        {
          binding: 'long',
          pointer: '/instructions',
          kind: 'directory',
          path: await realpath(f.instructions),
        },
      ]),
      /Overlapping editable destinations short\/instructions.*long\/instructions/,
    );
    assert.equal(
      pathContains(
        '\\\\server\\share\\resources',
        '\\\\SERVER\\share\\resources\\rules.md',
      ),
      true,
    );
  },
);
test('links in destination descendants and ancestors are rejected', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const outside = join(f.root, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'keep.md'), 'outside');
  await symlink(
    outside,
    join(f.instructions, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(f.app.apply('revision-initial'), /Linked destination/);
  assert.equal(await readFile(join(outside, 'keep.md'), 'utf8'), 'outside');
  await rm(join(f.instructions, 'linked'));
  await rm(f.instructions, { recursive: true });
  await symlink(
    outside,
    f.instructions,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(f.app.apply('revision-initial'), /Linked destination/);
});
test('initial file revisions preserve bytes and supported modes', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const target = join(f.project, 'prompt.md'),
    artifactPath = resourcePath('worker', '/prompt');
  const mapping = {
    pointer: '/prompt',
    kind: 'file',
    path: target,
    artifactPath,
  };
  await f.save(
    'revision-initial',
    [file(artifactPath, '\0binary\r\n', 0o600)],
    { sourceResources: [mapping] },
  );
  await f.app.apply('revision-initial');
  assert.deepEqual(await readFile(target), Buffer.from('\0binary\r\n'));
  if (process.platform !== 'win32')
    assert.equal((await lstat(target)).mode & 0o777, 0o600);
  assert.equal((await f.app.apply('revision-initial')).status, 'unchanged');
});
test('restoring an absent empty directory reports its creation before becoming a no-op', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  await f.save('revision-initial', []);
  await rm(f.instructions, { recursive: true });
  const change = { action: 'add', kind: 'directory', path: f.instructions };
  assert.deepEqual((await f.app.show('revision-initial')).changes, [change]);
  const applied = await f.app.apply('revision-initial');
  assert.equal(applied.status, 'applied');
  assert.deepEqual(applied.changes, [change]);
  assert.equal((await lstat(f.instructions)).isDirectory(), true);
  assert.equal((await f.app.apply('revision-initial')).status, 'unchanged');
});
test('new required ancestors are previewed and removed if publication fails', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const parent = join(f.project, 'new-parent'),
    nested = join(parent, 'deeper'),
    target = join(nested, 'prompt.md');
  const artifactPath = resourcePath('worker', '/prompt');
  await f.save('revision-initial', [file(artifactPath, 'saved prompt')], {
    sourceResources: [
      { pointer: '/prompt', kind: 'file', path: target, artifactPath },
    ],
  });
  const shown = await f.app.show('revision-initial');
  assert.deepEqual(
    (shown.changes as JsonObject[])
      .filter((change) => change.kind === 'directory')
      .map((change) => change.path),
    [parent, nested],
  );
  const original = filesystem.rename;
  filesystem.rename = async (from, to) => {
    if (to === target)
      throw new Error('injected write failure after directory creation');
    return original(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      f.app.apply('revision-initial'),
      /injected write failure/,
    );
  } finally {
    filesystem.rename = original;
    syncBuiltinESMExports();
  }
  await assert.rejects(lstat(parent), /ENOENT/);
  await assert.rejects(readFile(target), /ENOENT/);
  assert.equal((await f.app.apply('revision-initial')).status, 'applied');
  assert.equal(await readFile(target, 'utf8'), 'saved prompt');
  assert.equal((await f.app.apply('revision-initial')).status, 'unchanged');
});
test('directory application handles file/directory transitions and restores its previous snapshot on publish failure', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  await f.save('revision-file', [file(f.prefix + '/item', 'one')]);
  await f.save('revision-directory', [
    file(f.prefix + '/item/child.md', 'two'),
  ]);
  await f.app.apply('revision-file');
  await f.app.apply('revision-directory');
  assert.equal(
    await readFile(join(f.instructions, 'item', 'child.md'), 'utf8'),
    'two',
  );
  await f.app.apply('revision-file');
  assert.equal(await readFile(join(f.instructions, 'item'), 'utf8'), 'one');
  await f.save('revision-partial', [
    file(f.prefix + '/a.md', 'a'),
    file(f.prefix + '/b.md', 'b'),
  ]);
  const original = filesystem.rename;
  filesystem.rename = async (source, destination) => {
    if (destination === f.instructions && String(source).endsWith('next'))
      throw new Error('injected I/O failure');
    return original(source, destination);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      f.app.apply('revision-partial'),
      /injected I\/O failure/,
    );
  } finally {
    filesystem.rename = original;
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(join(f.instructions, 'item'), 'utf8'), 'one');
  await assert.rejects(readFile(join(f.instructions, 'a.md')), /ENOENT/);
  await assert.rejects(readFile(join(f.instructions, 'b.md')), /ENOENT/);
  await f.app.apply('revision-partial');
  assert.equal(await readFile(join(f.instructions, 'b.md'), 'utf8'), 'b');
  assert.equal((await f.app.apply('revision-partial')).status, 'unchanged');
});
test('multiple resources roll back together and the next gate owner recovers an interrupted rollback', async (t) => {
  for (const interruptRollback of [false, true])
    await t.test(String(interruptRollback), async (t) => {
      const f = await fixture();
      t.after(() => rm(f.root, { recursive: true, force: true }));
      const target = join(f.project, 'prompt.md');
      const prompt = {
        pointer: '/prompt',
        kind: 'file',
        path: target,
        artifactPath: resourcePath('worker', '/prompt'),
      };
      await f.save(
        'revision-initial',
        [
          file(prompt.artifactPath, 'new prompt'),
          file(f.prefix + '/new.md', 'new guide'),
        ],
        { sourceResources: [prompt, f.resource] },
      );
      await writeFile(target, 'old prompt');
      await writeFile(join(f.instructions, 'old.md'), 'old guide');
      const original = filesystem.rename;
      filesystem.rename = async (source, destination) => {
        if (destination === f.instructions && String(source).endsWith('next')) {
          assert.equal(await readFile(target, 'utf8'), 'new prompt');
          throw new Error('second publication failed');
        }
        if (
          interruptRollback &&
          destination === target &&
          String(source).endsWith('previous')
        )
          throw new Error('rollback interrupted');
        return original(source, destination);
      };
      syncBuiltinESMExports();
      try {
        await assert.rejects(
          f.app.apply('revision-initial'),
          interruptRollback
            ? /rollback interrupted/
            : /second publication failed/,
        );
      } finally {
        filesystem.rename = original;
        syncBuiltinESMExports();
      }
      if (interruptRollback) {
        assert.equal(await readFile(target, 'utf8'), 'new prompt');
        // Experiment startup and application take this same recoverable gate.
        const gate = await acquireResourceGate(f.directory);
        await gate.release();
      }
      assert.equal(await readFile(target, 'utf8'), 'old prompt');
      assert.deepEqual(await readdir(f.instructions), ['old.md']);
      assert.deepEqual((await readdir(f.project)).sort(), [
        'instructions',
        'prompt.md',
      ]);
      assert.equal((await f.app.apply('revision-initial')).status, 'applied');
      assert.deepEqual(await readdir(f.instructions), ['new.md']);
    });
});

test('recovery preserves external changes made to a published directory', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const target = join(f.project, 'prompt.md');
  const prompt = {
    pointer: '/prompt',
    kind: 'file',
    path: target,
    artifactPath: resourcePath('worker', '/prompt'),
  };
  await f.save(
    'revision-initial',
    [
      file(f.prefix + '/new.md', 'new guide'),
      file(prompt.artifactPath, 'new prompt'),
    ],
    { sourceResources: [f.resource, prompt] },
  );
  await writeFile(join(f.instructions, 'old.md'), 'old guide');
  await writeFile(target, 'old prompt');
  const external = join(f.instructions, 'someone-elses-file.txt');
  const rename = filesystem.rename;
  filesystem.rename = async (from, to) => {
    if (to === target && String(from).endsWith('next')) {
      await writeFile(external, 'external data');
      throw new Error('second publication failed');
    }
    return rename(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      f.app.apply('revision-initial'),
      /destination changed during recovery/,
    );
  } finally {
    filesystem.rename = rename;
    syncBuiltinESMExports();
  }
  await assert.rejects(
    acquireResourceGate(f.directory),
    /destination changed during recovery/,
  );
  assert.equal(await readFile(external, 'utf8'), 'external data');
  assert.equal(await readFile(target, 'utf8'), 'old prompt');
  await rm(external);
  const gate = await acquireResourceGate(f.directory);
  await gate.release();
  assert.deepEqual(await readdir(f.instructions), ['old.md']);
});

test('unresolved and cleanup owners block apply while list/show remain available', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  await mkdir(join(f.directory, 'locks', 'initializing.lock'), {
    recursive: true,
  });
  await assert.rejects(f.app.apply('revision-initial'), /initializing/);
  assert.equal((await f.app.list()).length, 1);
  assert.equal(
    (await f.app.show('revision-initial')).applicationAllowed,
    false,
  );
  await rm(join(f.directory, 'locks', 'initializing.lock'), {
    recursive: true,
  });
  await f.facts.write('experiments', 'uncertain', {
    id: 'uncertain',
    status: 'running',
  });
  await assert.rejects(f.app.apply('revision-initial'), /uncertain/);
});
for (const businessStatus of ['succeeded', 'failed', 'cancelled', undefined]) {
  for (const cleanupStatus of ['failed', 'unconfirmed']) {
    test(`${businessStatus ?? 'unpublished'} experiment with ${cleanupStatus} cleanup blocks source application until reconciliation`, async (t) => {
      const f = await fixture();
      const registry = new Registry();
      const manager = new Manager({
        registry,
        directory: f.directory,
        facts: f.facts,
        rootDirectory: f.project,
      });
      t.after(async () => {
        await manager.dispose();
        await registry.dispose();
        await rm(f.root, { recursive: true, force: true });
      });
      await writeFile(join(f.instructions, 'original.md'), 'local source');
      if (businessStatus)
        await f.facts.write('experiments', 'cleanup-owner', {
          id: 'cleanup-owner',
          status: businessStatus,
        });
      // Legacy aggregate cleanup records have no key embedded in their values.
      await f.facts.write('cleanup', 'cleanup-owner', {
        experimentId: 'cleanup-owner',
        status: cleanupStatus,
      });
      assert.equal((await f.app.list()).length, 1);
      assert.equal(
        (await f.app.show('revision-initial')).applicationAllowed,
        false,
      );
      await assert.rejects(f.app.apply('revision-initial'), /cleanup-owner/);
      assert.equal(
        await readFile(join(f.instructions, 'original.md'), 'utf8'),
        'local source',
      );
      assert.deepEqual(await readdir(f.instructions), ['original.md']);
      await manager.reconcileCleanup('cleanup-owner');
      assert.equal(
        (await f.app.show('revision-initial')).applicationAllowed,
        true,
      );
      await f.app.apply('revision-initial');
      assert.equal(
        await readFile(join(f.instructions, 'original.md'), 'utf8'),
        'original',
      );
      if (businessStatus)
        assert.equal(
          (await f.facts.read('experiments', 'cleanup-owner')).status,
          businessStatus,
        );
      else
        await assert.rejects(
          f.facts.read('experiments', 'cleanup-owner'),
          /ENOENT/,
        );
    });
  }
}
const malformedCleanupRecords: JsonObject[] = [
  {},
  { experimentId: 'different-owner', status: 'succeeded' },
  { experimentId: 'cleanup-owner', status: 'unsupported' },
];
for (const cleanup of malformedCleanupRecords) {
  test(`malformed aggregate cleanup ${JSON.stringify(cleanup)} blocks application without disabling inspection`, async (t) => {
    const f = await fixture();
    t.after(() => rm(f.root, { recursive: true, force: true }));
    await writeFile(join(f.instructions, 'original.md'), 'local source');
    await f.facts.write('experiments', 'cleanup-owner', {
      id: 'cleanup-owner',
      status: 'succeeded',
    });
    await f.facts.write('cleanup', 'cleanup-owner', cleanup);
    assert.equal((await f.app.list()).length, 1);
    assert.equal(
      (await f.app.show('revision-initial')).applicationAllowed,
      false,
    );
    await assert.rejects(f.app.apply('revision-initial'), /cleanup-owner/);
    assert.equal(
      await readFile(join(f.instructions, 'original.md'), 'utf8'),
      'local source',
    );
  });
}
test('cleanup with no identifiable owner blocks application while inspection remains available', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  await writeFile(join(f.instructions, 'original.md'), 'local source');
  await f.facts.write('cleanup', 'unpublished-owner', {
    status: 'unconfirmed',
  });
  assert.equal((await f.app.list()).length, 1);
  assert.equal(
    (await f.app.show('revision-initial')).applicationAllowed,
    false,
  );
  await assert.rejects(f.app.apply('revision-initial'), /unknown.*cleanup/i);
  assert.equal(
    await readFile(join(f.instructions, 'original.md'), 'utf8'),
    'local source',
  );
});
for (const aggregateStatus of ['succeeded', 'reconciled', undefined]) {
  test(`historical instance cleanup failures do not block ${aggregateStatus ?? 'absent'} experiment cleanup`, async (t) => {
    const f = await fixture();
    t.after(() => rm(f.root, { recursive: true, force: true }));
    await f.facts.write('experiments', 'old-owner', {
      id: 'old-owner',
      status: 'succeeded',
    });
    if (aggregateStatus)
      await f.facts.write('cleanup', 'old-owner', {
        experimentId: 'old-owner',
        status: aggregateStatus,
      });
    await f.facts.write('cleanup', 'old-instance', {
      experimentId: 'old-owner',
      status: 'failed',
      error: 'historical instance diagnostic',
    });
    await f.facts.write('cleanup', 'unrelated-instance', {
      experimentId: 'unrelated-owner',
      status: 'unconfirmed',
      error: 'historical diagnostic without a published experiment',
    });
    assert.equal(
      (await f.app.show('revision-initial')).applicationAllowed,
      true,
    );
    await f.app.apply('revision-initial');
    assert.equal(
      await readFile(join(f.instructions, 'original.md'), 'utf8'),
      'original',
    );
  });
}
test('separate process startup cannot load a Recipe while source application holds the data-root gate', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const gate = await acquireResourceGate(f.directory);
  const childScript = join(f.root, 'child.mjs');
  await writeFile(
    childScript,
    `import { Manager } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../../src/runtime/manager/index.ts', import.meta.url))).href)};\nimport { Registry } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../../src/runtime/registry/index.ts', import.meta.url))).href)};\nconst manager = new Manager({ registry: new Registry(), directory: ${JSON.stringify(f.directory)}, rootDirectory: ${JSON.stringify(f.project)} });\nprocess.send('ready');\ntry { await manager.run(${JSON.stringify(join(f.root, 'missing-recipe.yaml'))}); } catch(error) { process.send({done: String(error)}); }\nawait manager.dispose();`,
  );
  const child = fork(childScript, [], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(() => child.kill());
  const messages: unknown[] = [];
  child.on('message', (message) => messages.push(message));
  await new Promise<void>((resolve, reject) => {
    child.once('message', () => resolve());
    child.once('error', reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(messages, ['ready']);
  await gate.release();
  await new Promise<void>((resolve, reject) => {
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`child exit ${code}`)),
    );
    child.once('error', reject);
  });
  assert.equal(messages.length, 2);
  assert.match(JSON.stringify(messages[1]), /missing-recipe/);
});
test(
  'show holds the source gate until probe cleanup finishes before another process starts an experiment',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture();
    t.after(() => rm(f.root, { recursive: true, force: true }));
    await writeFile(join(f.instructions, 'original.md'), 'untouched');
    await f.save('revision-inspect', [
      file(f.prefix + '/a.md', 'a'),
      file(f.prefix + '/b.md', 'b'),
    ]);
    let cleaning!: () => void, resume!: () => void;
    const cleanupStarted = new Promise<void>((resolve) => {
      cleaning = resolve;
    });
    const cleanupAllowed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const originalRemove = filesystem.rm;
    filesystem.rm = async (...args) => {
      if (String(args[0]).includes('.rsi-name-check-')) {
        cleaning();
        await cleanupAllowed;
      }
      return originalRemove(...args);
    };
    syncBuiltinESMExports();
    const shown = f.app.show('revision-inspect');
    try {
      await cleanupStarted;
      assert.ok(
        (await readdir(f.instructions)).some((name) =>
          name.startsWith('.rsi-name-check-'),
        ),
      );
      const script = join(f.root, 'start-after-inspection.mjs');
      const source = (path: string): string =>
        pathToFileURL(fileURLToPath(new URL(path, import.meta.url))).href;
      await writeFile(
        script,
        `import { Manager } from ${JSON.stringify(source('../../src/runtime/manager/index.ts'))};
import { Registry } from ${JSON.stringify(source('../../src/runtime/registry/index.ts'))};
import { readdir } from 'node:fs/promises';
const registry = new Registry();
const manager = new Manager({ registry, directory: ${JSON.stringify(f.directory)}, rootDirectory: ${JSON.stringify(f.project)} });
process.send('ready');
try { await manager.run(${JSON.stringify(join(f.project, 'missing-recipe.yaml'))}); }
catch (error) { process.send({ done: String(error), entries: await readdir(${JSON.stringify(f.instructions)}) }); }
await manager.dispose(); await registry.dispose();`,
      );
      const child = fork(script, [], {
        execArgv: ['--import', 'tsx'],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      t.after(() => child.kill());
      const messages: unknown[] = [];
      child.on('message', (message) => messages.push(message));
      const exited = new Promise<number | null>((resolve, reject) => {
        child.once('exit', resolve);
        child.once('error', reject);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          child.once('message', () => resolve());
          child.once('error', reject);
        });
        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.deepEqual(messages, ['ready']);
        resume();
        assert.equal((await shown).applicationAllowed, true);
        assert.equal(await exited, 0);
        assert.equal(messages.length, 2);
        const completed = object(messages[1]);
        assert.match(string(completed.done), /missing-recipe/);
        assert.deepEqual(completed.entries, ['original.md']);
      } finally {
        resume();
        child.kill();
        await exited;
      }
    } finally {
      resume();
      await shown.catch(() => {});
      filesystem.rm = originalRemove;
      syncBuiltinESMExports();
    }
  },
);
test('separate process active and cleaning-up experiments block apply from any origin', async (t) => {
  const f = await fixture();
  const source = (path: string): string =>
    pathToFileURL(fileURLToPath(new URL(path, import.meta.url))).href;
  const policy = join(f.project, 'policy.yaml'),
    recipe = join(f.project, 'recipe.yaml');
  await writeFile(
    policy,
    JSON.stringify({
      schemaVersion: 'rsi.policy/v1',
      id: 'controlled',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
      require: { worker: { contract: 'contract.controlled-worker' } },
      output: {},
      steps: [{ id: 'work', type: 'invoke', use: 'worker', with: {} }],
    }),
  );
  await writeFile(
    recipe,
    JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      watchdog: false,
      memory: false,
      reflection: false,
      id: 'controlled',
      application: { plugin: 'controlled.application', config: {} },
      policy: { id: 'controlled', input: {}, config: {} },
      bindings: { worker: { plugin: 'controlled.worker', config: {} } },
      budget: { operations: 10, elapsedWallMs: 30000, cleanupReserveMs: 10000 },
    }),
  );
  const script = join(f.root, 'owner.mjs');
  await writeFile(
    script,
    `import { Manager } from ${JSON.stringify(source('../../src/runtime/manager/index.ts'))};
import { Registry } from ${JSON.stringify(source('../../src/runtime/registry/index.ts'))};
import { defineContract } from ${JSON.stringify(source('../../src/contracts/index.ts'))};
import { initializeEmptyApplication, unusedApplicationActions } from ${JSON.stringify(source('../helpers/application.ts'))};
const registry = new Registry();
const wait = (name) => { process.send(name); return new Promise(resolve => process.once('message', resolve)); };
registry.registerApplication({ id: 'controlled.application', configSchema: {type:'object'}, actions: {...unusedApplicationActions, initialize: initializeEmptyApplication} });
registry.registerOperation({ id: 'controlled.worker', contract: defineContract({ id:'contract.controlled-worker',input_schema:{type:'object'},output_schema:{type:'object'} }),configSchema:{type:'object'},async create(){return {async execute(){await wait('running');return {}},async dispose(){await wait('cleanup')}}}});
registry.registerPolicy('controlled',${JSON.stringify(policy)});
const manager = new Manager({registry,rootDirectory:${JSON.stringify(f.project)},directory:${JSON.stringify(f.directory)}});
await wait('ready');
await manager.run(${JSON.stringify(recipe)},{id:'active-owner'}); await manager.dispose();await registry.dispose();`,
  );
  const child = fork(script, [], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(async () => {
    child.kill();
    await rm(f.root, { recursive: true, force: true });
  });
  // A cold tsx child can take longer than the IPC deadline to load the runtime.
  // Complete that handshake before starting the experiment's own budget.
  const next = (phase: 'ready' | 'running' | 'cleanup'): Promise<void> =>
    new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          detach();
          reject(new Error(`controlled owner timed out waiting for ${phase}`));
        },
        phase === 'ready' ? 60_000 : 10_000,
      );
      function detach() {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('error', onError);
        child.off('exit', onExit);
      }
      function onMessage(message: unknown) {
        detach();
        resolve(message);
      }
      function onError(error: Error) {
        detach();
        reject(error);
      }
      function onExit(code: number | null) {
        detach();
        reject(new Error(`controlled owner exited ${code} before ${phase}`));
      }
      child.once('message', onMessage);
      child.once('error', onError);
      child.once('exit', onExit);
    }).then((message) => assert.equal(message, phase));
  await next('ready');
  const running = next('running');
  child.send('start');
  await running;
  await assert.rejects(f.app.apply('revision-initial'), /active-owner/);
  assert.equal(
    (await f.app.show('revision-initial')).applicationAllowed,
    false,
  );
  const cleanup = next('cleanup');
  child.send('complete-work');
  await cleanup;
  await assert.rejects(f.app.apply('revision-initial'), /active-owner/);
  const exited = new Promise<void>((resolve, reject) =>
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`owner exit ${code}`)),
    ),
  );
  child.send('complete-cleanup');
  await exited;
  await f.app.apply('revision-initial');
  assert.equal(
    await readFile(join(f.instructions, 'original.md'), 'utf8'),
    'original',
  );
});
test('concurrent applications in separate processes serialize through the same source gate', async (t) => {
  const f = await fixture();
  await f.save('revision-next', [file(f.prefix + '/original.md', 'next')]);
  let enter!: () => void, releaseRead!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const read = f.artifacts.readJson.bind(f.artifacts);
  let first = true;
  f.artifacts.readJson = async (ref) => {
    if (first) {
      first = false;
      enter();
      await waiting;
    }
    return read(ref);
  };
  const applying = f.app.apply('revision-initial');
  await entered;
  const source = (path: string): string =>
    pathToFileURL(fileURLToPath(new URL(path, import.meta.url))).href;
  const script = join(f.root, 'apply.mjs');
  await writeFile(
    script,
    `import { RevisionApplication } from ${JSON.stringify(source('../../src/runtime/evolution/application.ts'))};
import { FileArtifacts,FileFacts } from ${JSON.stringify(source('../../src/runtime/storage/index.ts'))};
const application = new RevisionApplication({directory:${JSON.stringify(f.directory)},rootDirectory:${JSON.stringify(f.project)},facts:new FileFacts(${JSON.stringify(join(f.directory, 'facts'))}),artifactsFor:()=>new FileArtifacts(${JSON.stringify(join(f.directory, 'artifacts'))})});
process.send('ready'); await application.apply('revision-next');process.send('applied');`,
  );
  const child = fork(script, [], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(async () => {
    releaseRead();
    child.kill();
    await applying.catch(() => {});
    await rm(f.root, { recursive: true, force: true });
  });
  const messages: unknown[] = [];
  child.on('message', (message) => messages.push(message));
  await new Promise<void>((resolve, reject) => {
    child.once('message', () => resolve());
    child.once('error', reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(messages, ['ready']);
  const exited = new Promise<void>((resolve, reject) =>
    child.once('exit', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`application child exit ${code}`)),
    ),
  );
  releaseRead();
  await applying;
  await exited;
  assert.deepEqual(messages, ['ready', 'applied']);
  assert.equal(
    await readFile(join(f.instructions, 'original.md'), 'utf8'),
    'next',
  );
});
test('a fresh experiment loads and delivers resources explicitly applied from an earlier experiment', async (t) => {
  const f = await fixture();
  const registry = new Registry(),
    manager = new Manager({
      registry,
      directory: f.directory,
      rootDirectory: f.project,
    });
  t.after(async () => {
    await manager.dispose();
    await registry.dispose();
    await rm(f.root, { recursive: true, force: true });
  });
  registry.registerApplication({
    id: 'fresh.application',
    configSchema: { type: 'object' },
    actions: {
      ...unusedApplicationActions,
      initialize: initializeEmptyApplication,
    },
  });
  const contract = defineContract({
    id: 'contract.fresh-reader',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
  });
  registry.registerOperation({
    id: 'fresh.reader',
    contract,
    configSchema: {
      type: 'object',
      properties: {
        instructions: { type: 'string', 'x-rsi-path': 'directory' },
      },
      required: ['instructions'],
    },
    async create(config) {
      return {
        async execute() {
          return {
            delivered: await readFile(
              join(string(config.instructions), 'original.md'),
              'utf8',
            ),
          };
        },
        async dispose() {},
      };
    },
  });
  const policy = join(f.project, 'policy.yaml'),
    recipe = join(f.project, 'recipe.yaml');
  await writeFile(
    policy,
    JSON.stringify({
      schemaVersion: 'rsi.policy/v1',
      id: 'fresh',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
      require: { reader: { contract: contract.id } },
      output: '${{ steps.read.output }}',
      steps: [{ id: 'read', type: 'invoke', use: 'reader', with: {} }],
    }),
  );
  await writeFile(
    recipe,
    JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      watchdog: false,
      memory: false,
      reflection: false,
      id: 'fresh',
      application: { plugin: 'fresh.application', config: {} },
      policy: { id: 'fresh', input: {}, config: {} },
      bindings: {
        reader: {
          plugin: 'fresh.reader',
          config: { instructions: './instructions' },
        },
      },
      budget: { operations: 10, elapsedWallMs: 10000 },
    }),
  );
  registry.registerPolicy('fresh', policy);
  await f.save('revision-delivered', [
    file(f.prefix + '/original.md', 'applied earlier instructions'),
  ]);
  await f.app.apply('revision-delivered');
  const result = await manager.run(recipe, { id: 'fresh-run' });
  assert.equal(result.status, 'succeeded');
  assert.equal(object(result.output).delivered, 'applied earlier instructions');
});

test('Memory applies to the recorded root seed and refuses protected export directories', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const memory = new MemoryApplication({
    facts: f.facts,
    artifactsFor: () => f.artifacts,
    directory: f.directory,
    rootDirectory: f.project,
  });
  const artifactRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [file('notes/check.md', 'saved')],
  });
  await f.facts.write('memory-revisions', 'initial', {
    ref: 'initial',
    rootRef: 'initial',
    kind: 'initial',
    experimentId: 'exp',
    artifactRef,
    sourceDirectory: f.instructions,
  });
  await f.facts.write('memory-revisions', 'next', {
    ref: 'next',
    rootRef: 'initial',
    parentRef: 'initial',
    kind: 'generated',
    experimentId: 'exp',
    artifactRef,
  });
  await writeFile(join(f.instructions, 'obsolete.md'), 'obsolete');
  assert.equal((await memory.apply('next')).status, 'applied');
  assert.deepEqual(await readdir(f.instructions), ['notes']);
  assert.equal(
    await readFile(join(f.instructions, 'notes', 'check.md'), 'utf8'),
    'saved',
  );
  for (const to of [
    f.project,
    f.directory,
    join(f.project, '.git', 'hidden'),
  ]) {
    assert.equal((await memory.show('next', { to })).applicationAllowed, false);
    await assert.rejects(
      memory.apply('next', { to }),
      /Protected destination|project/,
    );
  }
});

test('multiple revision exports map each resource by binding and pointer', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const prompt = {
    pointer: '/prompt',
    kind: 'file',
    path: join(f.project, 'prompt.md'),
    artifactPath: resourcePath('worker', '/prompt'),
  };
  await f.save(
    'revision-initial',
    [
      file(f.prefix + '/a.md', 'guide'),
      file(prompt.artifactPath, 'prompt text'),
    ],
    { sourceResources: [f.resource, prompt] },
  );
  const to = join(f.project, 'export');
  const preview = await f.app.show('revision-initial', { to });
  assert.equal(preview.applicationAllowed, true);
  assert.deepEqual(
    (preview.destinations as JsonObject[]).map((resource) => resource.path),
    [join(to, 'worker', 'instructions'), join(to, 'worker', 'prompt')],
  );
  await f.app.apply('revision-initial', { to });
  assert.equal(
    await readFile(join(to, 'worker', 'instructions', 'a.md'), 'utf8'),
    'guide',
  );
  assert.equal(
    await readFile(join(to, 'worker', 'prompt'), 'utf8'),
    'prompt text',
  );
});

test('joint revisions skip untouched roots and export changed protected resources under their snapshot paths', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const builtIn = fileURLToPath(
    new URL('../../src/plugins/reflection-agent/prompt.md', import.meta.url),
  );
  const roots = await resolveCoveringRoots([
    {
      binding: 'reader',
      pointer: '/notes',
      kind: 'directory',
      path: f.instructions,
    },
    { binding: 'editor', pointer: '/prompt', kind: 'file', path: builtIn },
  ]);
  const notes = 'resources/reader/notes',
    prompt = 'resources/editor/prompt';
  const save = async (
    ref: string,
    parentRef: string | null,
    edited: string,
    mode: number,
  ) => {
    const initial = parentRef === null;
    const resourceRef = await f.artifacts.putJson({
      kind: 'file-tree',
      files: [
        file('manifest.json', '{}'),
        file(notes + '/a.md', edited),
        file(prompt, 'protected', mode),
      ],
    });
    await f.facts.write('revisions', ref, {
      ref,
      parentRef,
      rootRef: 'joint-initial',
      kind: initial ? 'initial' : 'generated',
      experimentId: 'joint',
      policyScopeId: 'root',
      bindings: ['editor', 'reader'],
      sourceRoots: roots,
      resourceRef,
      ...(!initial
        ? { changedBindings: mode === 0o644 ? ['reader'] : ['editor'] }
        : {}),
    });
  };
  await save('joint-initial', null, 'old', 0o644);
  await save('joint-one', 'joint-initial', 'new', 0o644);
  await save('joint-two', 'joint-one', 'new', 0o600);
  const listing = await f.app.list('joint');
  assert.deepEqual(
    listing.map((r) => r.revisionID),
    ['joint-two', 'joint-one', 'joint-initial'],
  );
  assert.deepEqual(listing[0]!.changedBindings, ['editor']);
  const initialExport = join(f.project, 'initial-export');
  assert.equal((await f.app.show('joint-initial')).applicationAllowed, false);
  await assert.rejects(f.app.apply('joint-initial'), /Protected destination/);
  assert.equal(
    (await f.app.apply('joint-initial', { to: initialExport })).status,
    'applied',
  );
  assert.equal(
    await readFile(join(initialExport, 'reader/notes/a.md'), 'utf8'),
    'old',
  );
  assert.equal(
    await readFile(join(initialExport, 'editor/prompt'), 'utf8'),
    'protected',
  );
  const preview = await f.app.show('joint-one');
  assert.equal(preview.applicationAllowed, true, String(preview.restrictions));
  assert.deepEqual(
    (preview.destinations as JsonObject[]).map((r) => r.path),
    [f.instructions],
  );
  assert.deepEqual(
    (preview.snapshot as FileTreeFile[]).map((r) => r.path).sort(),
    [prompt, notes + '/a.md'],
  );
  assert.equal((await f.app.apply('joint-one')).status, 'applied');
  assert.equal(await readFile(join(f.instructions, 'a.md'), 'utf8'), 'new');
  assert.equal((await f.app.show('joint-two')).applicationAllowed, false);
  await assert.rejects(f.app.apply('joint-two'), /Protected destination/);
  const to = join(f.project, 'export');
  await f.app.apply('joint-one', { to });
  assert.deepEqual(await readdir(to), ['reader']);
  await f.app.apply('joint-two', { to });
  assert.equal(await readFile(join(to, 'reader/notes/a.md'), 'utf8'), 'new');
  assert.equal(await readFile(join(to, 'editor/prompt'), 'utf8'), 'protected');
  const outside = join(f.project, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'keep.md'), 'untouched');
  const one = await f.facts.read('revisions', 'joint-one');
  await f.facts.write('revisions', 'redirected', {
    ...one,
    ref: 'redirected',
    sourceRoots: roots.map((root) =>
      root.path === f.instructions ? { ...root, path: outside } : root,
    ),
  });
  await assert.rejects(f.app.apply('redirected'), /mapping differs/);
  await rm(f.instructions, { recursive: true });
  await symlink(
    outside,
    f.instructions,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(f.app.apply('joint-one'), /Linked destination/);
  assert.deepEqual(await readdir(outside), ['keep.md']);
});

test('joint directory publication preserves selected empty directories and supports baseline rollback', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const nested = join(f.instructions, 'container', 'empty');
  await mkdir(nested, { recursive: true });
  await mkdir(join(f.instructions, 'obsolete'));
  const roots = await resolveCoveringRoots([
    {
      binding: 'worker',
      pointer: '/instructions',
      kind: 'directory',
      path: f.instructions,
    },
    { binding: 'reader', pointer: '/notes', kind: 'directory', path: nested },
  ]);
  const prefix = roots[0]!.artifactPath;
  for (const [ref, parentRef, text] of [
    ['seed', null, 'before'],
    ['next', 'seed', 'after'],
  ] as const) {
    const resourceRef = await f.artifacts.putJson({
      kind: 'file-tree',
      files: [file(prefix + '/rules.md', text)],
    });
    await f.facts.write('revisions', ref, {
      ref,
      parentRef,
      rootRef: 'seed',
      kind: parentRef ? 'generated' : 'initial',
      experimentId: 'nested',
      policyScopeId: 'root',
      bindings: ['reader', 'worker'],
      sourceRoots: roots,
      resourceRef,
    });
  }
  for (const to of [undefined, join(f.project, 'export')]) {
    const root = to ?? f.instructions;
    const preview = await f.app.show('next', { to });
    assert.equal(
      preview.applicationAllowed,
      true,
      String(preview.restrictions),
    );
    assert.ok(
      !(preview.changes as JsonObject[]).some(
        (change) => change.action === 'remove' && change.path === nested,
      ),
    );
    await f.app.apply('next', { to });
    assert.equal(await readFile(join(root, 'rules.md'), 'utf8'), 'after');
    assert.deepEqual(await readdir(join(root, 'container', 'empty')), []);
    await assert.rejects(lstat(join(root, 'obsolete')), /ENOENT/);
    assert.equal((await f.app.apply('next', { to })).status, 'unchanged');
    const baseline = await f.app.show('seed', { to });
    assert.equal(baseline.applicationAllowed, true);
    assert.deepEqual(baseline.changes, [
      { action: 'replace', path: join(root, 'rules.md') },
    ]);
    assert.equal((await f.app.apply('seed', { to })).status, 'applied');
    assert.equal(await readFile(join(root, 'rules.md'), 'utf8'), 'before');
    assert.equal((await f.app.apply('seed', { to })).status, 'unchanged');
  }
});
