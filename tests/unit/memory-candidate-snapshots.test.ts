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

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { messageData, submit } from '../helpers/memory-agent.js';
import { memoryFixture } from '../helpers/memory-runtime.js';
import { measurementFixture } from '../helpers/manager-fixture.js';
import { GlobalReader } from '../../src/runtime/evolution/global-reader.js';
import { parseLockedConfig } from '../../src/runtime/evolution/schema.js';
import { MemorySync } from '../../src/runtime/services/memory-sync.js';
import {
  snapshotLibrary,
  importBundle,
} from '../../src/runtime/services/memory-transfer.js';
import {
  browseLibrary,
  libraryMaterial,
} from '../../src/runtime/services/experience-library.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import { object, string, strings } from '../../src/shared/json.js';

const source =
  'def compute():\n    return "before"\n' + '# source context\n'.repeat(240);
const changed = source.replace('before', 'after');
const path = 'model/main.py';
const base = { topicId: 'I01' };

async function publish(
  t: TestContext,
  mode?: 'full' | 'changed',
  extraFiles = 0,
) {
  let parent: string | undefined;
  let candidateId = '';
  const f = await memoryFixture(
    t,
    async (ctx) => {
      const files = Object.entries({
        [path]: parent ? changed : source,
        'shared.py': '# only in full source\n',
        'copy.py': '# only in full source\n',
        'secret.env': 'private-data',
        'db/cache/inputs.py': 'private-data',
        'dataset/train.py': 'private-data',
        'weights.pt': 'private-data',
        'local.py': 'password="private-data"\n',
        'binary.py': '\0private-data',
        'huge.py': '# too large\n'.repeat(1200),
        ...Object.fromEntries(
          Array.from({ length: extraFiles }, (_, n) => [
            'extra/' + n + '.py',
            '# shared body\n',
          ]),
        ),
      }).map(([path, content]) => ({
        path,
        mode: 420,
        base64: Buffer.from(content).toString('base64'),
      }));
      const ref = await ctx.recordCandidate(
        await ctx.artifacts.putJson({ kind: 'file-tree', files }),
        parent ?? string((await ctx.facts.list('candidates'))[0]!.ref),
      );
      parent = ref;
      const m = await measurementFixture(ctx);
      m.candidateRef = ref;
      return {
        candidateRef: ref,
        measurementRef: await ctx.recordMeasurement(m),
        latency: 3.17,
      };
    },
    async (request, ctx) => {
      const data = messageData(request.message);
      if (Array.isArray(data.findings))
        return submit(ctx, {
          topics: [
            {
              id: base.topicId,
              topic: 'Time features',
              summary: 'Review results',
              category: 'Latency',
              findings: data.findings.map((raw) => object(raw).id!),
            },
          ],
          report: 'Recorded.',
        });
      const calls = object(
        await ctx.callAgentTool('session_query', { binding: 'driver' }),
      ).items;
      assert.ok(Array.isArray(calls) && calls.length === 2);
      const evidence: string[] = [];
      for (const [i, item] of calls.entries()) {
        const { sessionId, id, links } = object(item);
        candidateId = strings(links).find((key) => key.startsWith('C'))!;
        if (i === 1)
          evidence.push(
            string(
              object(
                await ctx.callAgentTool('session_query', {
                  sessionId,
                  id: candidateId,
                  view: 'diff',
                }),
              ).evidence,
            ),
          );
        evidence.push(
          string(
            object(await ctx.callAgentTool('session_query', { sessionId, id }))
              .evidence,
          ),
        );
      }
      return submit(ctx, {
        tasks: [],
        findings: [
          {
            finding: 'Check ' + candidateId + ' before reuse.',
            conditions: { model: 'HSTU' },
            evidence,
          },
        ],
      });
    },
    {
      evidence: {
        view: 'training',
        ...(mode ? { candidateSnapshots: mode } : {}),
        maxMaterialBytes: 10000,
      },
    },
    2,
  );
  const result = await f.run();
  assert.equal(result.status, 'succeeded');
  const records = f.manager.records('test');
  const [run] = await records.list('evolution-runs');
  assert.equal(run?.status, 'updated', JSON.stringify(run));
  const config = parseLockedConfig(
    'memory',
    (await records.read('definitions', 'test')).memory!,
  );
  const target = join(f.manager.rootDirectory, 'recipient');
  const receiver = new ExperienceLibrary(target, 'default');
  const context = f.manager
    .experimentContext('recipient')
    .extend({ dataDirectory: target });
  return {
    ...f,
    config,
    receiver,
    context,
    target,
    query: { ...base, candidateId },
  };
}

test(
  'Dreaming links sealed source, change and evaluation across a Git handoff without raw history',
  { timeout: 120000 },
  async (t) => {
    const { lib, config, receiver, context, query, target } = await publish(
      t,
      'full',
    );
    const bundle = snapshotLibrary(lib);
    const contents = Object.values(bundle.materials);
    assert.equal(
      contents.filter((m) => m.text === '# only in full source\n').length,
      1,
    );
    assert.doesNotMatch(JSON.stringify(bundle), /private-data|too large/);
    const remote = join(target, 'repo.git');
    execFileSync('git', ['init', '--bare', '-q', remote], {
      windowsHide: true,
    });
    const sender = new MemorySync(lib, remote, config.maxMaterialBytes);
    await sender.pull();
    assert.equal(await sender.publish(), 'pushed');
    await new MemorySync(receiver, remote, config.maxMaterialBytes).pull();
    assert.deepEqual(snapshotLibrary(receiver), bundle);
    const reader = await GlobalReader.open(context, config);
    assert.doesNotMatch(
      JSON.stringify(await reader.query(base)),
      /source context|main\.py/,
    );
    const detail = await reader.query(query);
    assert.equal(detail.snapshot, 'full');
    assert.deepEqual(detail.evidence, [
      { kind: 'diff', evidenceId: 'E02' },
      { kind: 'evaluation', evidenceId: 'E03' },
    ]);
    assert.equal(detail.omitted, 6);
    assert.doesNotMatch(JSON.stringify(detail), /source context/);
    assert.match(
      string((await reader.query({ ...base, evidenceId: 'E03' })).text),
      /3\.17/,
    );
    const first = await reader.query({ ...query, path });
    const last = await reader.query({
      ...query,
      path,
      offset: first.nextOffset,
    });
    assert.equal(string(first.text) + string(last.text), changed);
    const copy = await reader.query(
      { ...query, path, file: true },
      async (_ref, content) => {
        assert.equal(content, changed);
        return 'copy';
      },
    );
    assert.equal(copy.path, 'copy');
    await assert.rejects(
      reader.query({ ...query, path: '../model/main.py' }),
      /unavailable/,
    );
    await assert.rejects(
      reader.query({ ...query, path: 'huge.py' }),
      /unavailable/,
    );
    await assert.rejects(
      reader.query({ ...query, sessionId: 'other' }),
      /unavailable/,
    );
    assert.deepEqual(
      (await reader.query({ source: 'history', experimentId: 'test' })).items,
      [],
    );
    const restricted = await GlobalReader.open(context, {
      ...config,
      evidenceView: 'execution',
    });
    await assert.rejects(restricted.query(query), /visible|unavailable/);
    const ref = bundle.experiences[0]!.observations[0]!.evidence![1]!;
    const local = browseLibrary(target, {}, true).detail!;
    assert.ok(
      local.candidateLinks?.some(
        (item) => item.candidateId === query.candidateId,
      ),
    );
    assert.equal(
      browseLibrary(target, {}, false).detail?.candidateLinks,
      undefined,
    );
    assert.equal(
      libraryMaterial(target, 'default', ref, { ...query, path }).text,
      changed,
    );
    const fileRef = Object.keys(bundle.materials).find(
      (id) => bundle.materials[id]!.text === changed,
    )!;
    assert.throws(
      () => libraryMaterial(target, 'default', fileRef),
      /no longer referenced/,
    );
    delete bundle.materials[fileRef];
    assert.throws(() => importBundle(receiver, bundle), /Missing material/);
    receiver.write((state) => {
      state.topics = [];
    });
    assert.equal(Object.keys(snapshotLibrary(receiver).materials).length, 0);
    assert.throws(
      () => libraryMaterial(target, 'default', ref, { ...query, path }),
      /no longer referenced/,
    );
    assert.equal((await reader.query({ ...query, path })).text, first.text);
  },
);

test('Changed mode excludes unchanged source and checks nested content hashes on import', async (t) => {
  const { lib, config, receiver, context, query } = await publish(t, 'changed');
  const bundle = snapshotLibrary(lib);
  importBundle(receiver, bundle);
  assert.equal(importBundle(receiver, bundle).changed, false);
  const reader = await GlobalReader.open(context, config);
  const result = await reader.query(query);
  assert.deepEqual(result.items, [{ path, redacted: false }]);
  await assert.rejects(
    reader.query({ ...query, path: 'shared.py' }),
    /unavailable/,
  );
  const entry = Object.values(bundle.materials).find(
    (item) => item.text === changed,
  )!;
  entry.text = 'substitution';
  assert.throws(() => importBundle(receiver, bundle), /hash mismatch/);
});

test('Links work without opting an existing experiment into source sharing', async (t) => {
  const { lib, config, receiver, context, query } = await publish(t);
  const bundle = snapshotLibrary(lib);
  assert.equal(Object.keys(bundle.materials).length, 3);
  importBundle(receiver, bundle);
  const reader = await GlobalReader.open(context, config);
  const result = await reader.query(query);
  assert.equal(result.snapshot, null);
  assert.deepEqual(result.items, []);
  await assert.rejects(reader.query({ ...query, path }), /unavailable/);
  assert.throws(
    () =>
      parseLockedConfig('memory', {
        ...config,
        evidenceView: 'execution',
        candidateSnapshots: 'full',
      }),
    /training/,
  );
});

test('Identical Session labels from different sources require an explicit receipt, even if experiment IDs match', async (t) => {
  const { lib, config, receiver, context, query } = await publish(t, 'full');
  importBundle(receiver, snapshotLibrary(lib));
  const finding = lib.snapshot().topics[0]!.observations[0]!;
  const original = lib.material(finding.evidence![1]!);
  const candidateRef = 'candidate-different';
  const ref = receiver.saveMaterial({
    ...original,
    source: {
      ...original.source,
      candidates: [{ candidateRef }],
      candidateLinks: [
        { candidateId: query.candidateId, candidateRef, kind: 'diff' },
      ],
    },
  });
  receiver.write((db) => {
    db.topics[0]!.observations[0]!.evidence!.push(ref);
  });
  const reader = await GlobalReader.open(context, config);
  const choices = await reader.query(query);
  assert.match(string(choices.select), /evidenceId/);
  await assert.rejects(reader.query({ ...query, path }), /Ambiguous/);
  const first = { ...query, evidenceId: 'E02', path };
  assert.match(string((await reader.query(first)).text), /after/);
  await assert.rejects(
    reader.query({ ...query, evidenceId: 'E04', path }),
    /unavailable/,
  );
  await assert.rejects(
    reader.query({ ...first, findingId: 'missing' }),
    /visible|unavailable/,
  );
  const limited = await GlobalReader.open(context, {
    ...config,
    budget: { evidenceBytes: 100 },
  });
  await assert.rejects(
    limited.query({ ...first, file: true }, async () =>
      assert.fail('published an oversized file'),
    ),
    /budget/,
  );
});

test('Existing diff and evaluation receipts stay discoverable without raw history or a new snapshot', async (t) => {
  const { receiver, context, config } = await publish(t);
  const source = {
    experimentId: 'prior',
    sessionId: 'default',
    snapshot: 'original',
    candidates: [{ candidateRef: 'candidate-old' }],
    linked: [{ type: 'candidate', candidateRef: 'candidate-old' }],
  };
  const diff = receiver.saveMaterial({
    source,
    view: 'training',
    name: 'default P12 diff',
    text: JSON.stringify([{ id: 'C13', diff: 'change' }]),
  });
  const evaluation = receiver.saveMaterial({
    source,
    view: 'training',
    name: 'default E14 detail',
    text: JSON.stringify({
      id: 'E14',
      links: ['C13'],
      output: { latency: 3.17 },
    }),
  });
  receiver.write((state) => {
    state.topics = [
      {
        id: base.topicId,
        topic: 'Latency',
        observations: [
          {
            id: 'F1',
            finding: 'C13 was selected',
            evidence: [diff, evaluation],
            updatedAt: new Date(0).toISOString(),
          },
        ],
      },
    ];
  });
  const reader = await GlobalReader.open(context, config);
  const result = await reader.query({ ...base, candidateId: 'C13' });
  assert.equal(result.snapshot, null);
  assert.deepEqual(result.evidence, [
    { kind: 'diff', evidenceId: 'E01' },
    { kind: 'evaluation', evidenceId: 'E02' },
  ]);
});

test('A small index budget retains a readable subset with an explicit omission count', async (t) => {
  const { lib, receiver, context, config, query } = await publish(
    t,
    'full',
    128,
  );
  const bundle = snapshotLibrary(lib);
  importBundle(receiver, bundle);
  const reader = await GlobalReader.open(context, config);
  let result = await reader.query(query);
  assert.equal(result.snapshot, 'full');
  assert.ok(Number(result.omitted) > 6);
  let listed = 0;
  for (;;) {
    assert.ok(Array.isArray(result.items));
    listed += result.items.length;
    if (!result.nextPage) break;
    result = await reader.query({ ...query, page: result.nextPage });
  }
  assert.equal(listed + Number(result.omitted), 138);
  assert.match(string((await reader.query({ ...query, path })).text), /after/);
});
