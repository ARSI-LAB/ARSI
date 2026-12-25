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
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext } from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';
import { setTimeout as delay } from 'node:timers/promises';
import {
  readEmbeddingIdentity,
  retrieveStaticKnowledge,
  retrieveMetricsKnowledge,
} from '../../src/plugins/proposer-operator/resources.js';
import type { EmbeddingConfig } from '../../src/plugins/proposer-operator/schema.js';
import type { StaticIssue } from '../../src/plugins/shared/operator-attempt/schema.js';

import { waitForProcessExit } from '../helpers/process-exit.js';
import { prepareKnowledgeFixture } from '../fixtures/operator-proposer/setup.js';

const processGroupSkip =
  process.platform === 'win32' && 'Requires POSIX worker process groups';

const issue: StaticIssue = {
  issue_type: 'core_partition',
  issue_summary: 'Independent row work uses a fixed grid',
  problematic_code: ['grid = (1,)'],
  evidence: ['The source contains one fixed program'],
};
const digest = (bytes: string): string =>
  createHash('sha256').update(bytes).digest('hex');

async function fixture(mode = 'success', batchSize = 32) {
  const directory = await mkdtemp(join(tmpdir(), 'operator-retrieval-test-'));
  const modelDirectory = join(directory, 'model');
  await mkdir(modelDirectory);
  await writeFile(
    join(modelDirectory, 'weights.bin'),
    'fixed local model bytes',
  );
  const identityFile = join(directory, 'identity.json');
  await writeFile(
    identityFile,
    JSON.stringify({
      schemaVersion: 'rsi.operator-embedding-identity/v1',
      model: { id: mode, revision: 'test' },
      encoding: {
        queryPromptName: 'query',
        normalizeEmbeddings: true,
        device: 'cpu',
        batchSize,
      },
      files: [
        { path: 'weights.bin', sha256: digest('fixed local model bytes') },
      ],
    }),
  );
  const worker = join(directory, 'fake-python.mjs');
  await writeFile(
    worker,
    `#!/usr/bin/env node\nimport {readFile,writeFile} from 'node:fs/promises';\nconst args=process.argv;const input=JSON.parse(await readFile(args[args.indexOf('--request')+1],'utf8'));const identity=JSON.parse(await readFile(input.identityFile,'utf8'));\nif(identity.model.id.startsWith('descendant')){const {spawn}=await import('node:child_process');const {dirname,join}=await import('node:path');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});child.unref();await writeFile(join(dirname(args[args.indexOf('--request')+1]),'descendant.pid'),String(child.pid));if(identity.model.id==='descendant-hang'){setInterval(()=>{},1000);await new Promise(()=>{});}}\nif(['exit','descendant-exit'].includes(identity.model.id)){process.stderr.write('worker failed');process.exit(7);}\nif(identity.model.id==='hang'){setInterval(()=>{},1000);await new Promise(()=>{});}\nif(identity.model.id==='oversize'){process.stdout.write('x'.repeat(200000));setInterval(()=>{},1000);await new Promise(()=>{});}\nconst result={schemaVersion:'rsi.operator-retrieval/v1',embeddingDigest:input.embeddingDigest,resourcesDigest:input.resourcesDigest,matches:[],knowledgeContext:'',omitted:{techniques:[],examples:[]},model:identity.model,runtime:{python:'fixture',sentenceTransformers:'fixture',transformers:'fixture',torch:'fixture'}};\nif(identity.model.id==='wrong-identity')result.embeddingDigest='0'.repeat(64);\nawait writeFile(args[args.indexOf('--response')+1],JSON.stringify(result));\n`,
  );
  await chmod(worker, 0o755);
  const resourcesDirectory = join(directory, 'resources');
  await prepareKnowledgeFixture(resourcesDirectory);
  const config: EmbeddingConfig = {
    resourcesDirectory,
    retrievalScript: worker,
    python: worker,
    modelDirectory,
    identityFile,
    device: 'cpu',
    timeoutMs: 2000,
    similarityThreshold: 0.6,
  };
  const context = new RuntimeContext().extend({
    directory: join(directory, 'call'),
    signal: new AbortController().signal,
  });
  return { directory, config, context };
}

test('local retrieval owns one CPU worker and preserves a normal empty match with identity evidence', async (t) => {
  if (processGroupSkip) return t.skip(processGroupSkip);
  const f = await fixture('success', 1);
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const identity = await readEmbeddingIdentity(f.config);
  assert.equal(identity.identity.encoding.batchSize, 1);
  assert.equal(
    identity.digest,
    digest(await readFile(f.config.identityFile, 'utf8')),
  );
  const result = await retrieveStaticKnowledge([issue], f.config, f.context);
  assert.deepEqual(result.matches, []);
  assert.equal(result.knowledgeContext, '');
  assert.equal(result.embeddingDigest, identity.digest);
  const request = JSON.parse(
    await readFile(join(f.context.directory, 'retrieval/request.json'), 'utf8'),
  );
  assert.equal(request.device, 'cpu');
  assert.deepEqual(request.issues, [issue]);
  const recorded = JSON.parse(
    await readFile(join(f.context.directory, 'retrieval/result.json'), 'utf8'),
  );
  assert.deepEqual(recorded, result);
});

test('metrics retrieval preserves its query, free technique ID, nullable example and persisted identities', async (t) => {
  if (processGroupSkip) return t.skip(processGroupSkip);
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const document = 'Measured vector bottleneck technique';
  const documentPath = 'knowledge/vector.txt';
  await writeFile(join(f.config.resourcesDirectory, documentPath), document);
  const manifest = JSON.stringify({
    schemaVersion: 'rsi.operator-knowledge/v1',
    techniques: [],
    metrics: [{ id: 'category_vector', document: documentPath, example: null }],
    resources: [{ path: documentPath, sha256: digest(document) }],
  });
  await writeFile(
    join(f.config.resourcesDirectory, 'knowledge/manifest.json'),
    manifest,
  );
  const worker = `
import { readFile, writeFile } from 'node:fs/promises';
const argument = (name) => process.argv[process.argv.indexOf(name) + 1];
const request = JSON.parse(await readFile(argument('--request'), 'utf8'));
const identity = JSON.parse(await readFile(request.identityFile, 'utf8'));
await writeFile(argument('--response'), JSON.stringify({
  schemaVersion: 'rsi.operator-retrieval/v1',
  embeddingDigest: request.embeddingDigest,
  resourcesDigest: request.resourcesDigest,
  model: identity.model,
  matches: [{
    techniqueId: 'category_vector',
    score: 0.9,
    issueIndexes: [0],
    sourceReference: 'fixture/vector',
    documentDigest: '${digest(document)}',
    exampleDigest: null,
  }],
  knowledgeContext: '${document}',
  omitted: { techniques: [], examples: [] },
  runtime: { python: 'fixture', sentenceTransformers: 'fixture', transformers: 'fixture', torch: 'fixture' },
}));
`;
  await writeFile(f.config.retrievalScript, worker);
  const result = await retrieveMetricsKnowledge(
    'vector bottleneck',
    { ...f.config, python: process.execPath },
    f.context,
  );
  assert.equal(result.matches[0]?.techniqueId, 'category_vector');
  assert.equal(result.matches[0]?.exampleDigest, null);
  assert.equal(result.matches[0]?.documentDigest, digest(document));
  assert.equal(result.resourcesDigest, digest(manifest));
  assert.equal(result.workerDigest, digest(worker));
  assert.equal(
    result.embeddingDigest,
    digest(await readFile(f.config.identityFile, 'utf8')),
  );
  const request = JSON.parse(
    await readFile(join(f.context.directory, 'retrieval/request.json'), 'utf8'),
  );
  assert.equal(request.mode, 'metrics');
  assert.equal(request.query, 'vector bottleneck');
  const recorded = JSON.parse(
    await readFile(join(f.context.directory, 'retrieval/result.json'), 'utf8'),
  );
  assert.deepEqual(recorded, result);
});

test(
  'Windows retrieval reports the unsupported process-group capability',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const { directory, config, context } = await fixture();
    t.after(() => rm(directory, { recursive: true, force: true }));
    await assert.rejects(
      retrieveStaticKnowledge([issue], config, context),
      /requires POSIX process-group cleanup/,
    );
    await assert.rejects(
      readFile(join(context.directory, 'retrieval/process.json')),
      { code: 'ENOENT' },
    );
  },
);

test('embedding identity rejects changed, unlisted or missing model bytes before worker launch', async (t) => {
  for (const change of ['changed', 'unlisted', 'missing']) {
    const f = await fixture();
    t.after(() => rm(f.directory, { recursive: true, force: true }));
    if (change === 'changed')
      await writeFile(
        join(f.config.modelDirectory, 'weights.bin'),
        'different',
      );
    if (change === 'unlisted')
      await writeFile(join(f.config.modelDirectory, 'other.bin'), 'unlisted');
    if (change === 'missing')
      await rm(join(f.config.modelDirectory, 'weights.bin'));
    await assert.rejects(
      retrieveStaticKnowledge([issue], f.config, f.context),
      /identity|model|digest|file/i,
    );
  }
});

test('embedding identity verifies a complete model inventory beyond ten thousand files', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const contents = 'Inventoried model bytes';
  const extra = Array.from({ length: 10000 }, (_, index) => ({
    path: `model-${String(index).padStart(5, '0')}.bin`,
    sha256: digest(contents),
  }));
  for (let offset = 0; offset < extra.length; offset += 64)
    await Promise.all(
      extra
        .slice(offset, offset + 64)
        .map((file) =>
          writeFile(join(f.config.modelDirectory, file.path), contents),
        ),
    );
  const files = [
    { path: 'weights.bin', sha256: digest('fixed local model bytes') },
    ...extra,
  ];
  await writeFile(
    f.config.identityFile,
    JSON.stringify({
      ...object(JSON.parse(await readFile(f.config.identityFile, 'utf8'))),
      files,
    }),
  );
  const result = await readEmbeddingIdentity(f.config);
  assert.equal(result.identity.files.length, 10001);
  assert.deepEqual(result.identity.files, files);
});

test('retrieval inherits host thread settings and confirms cleanup after cancellation without a local deadline', async (t) => {
  if (processGroupSkip) return t.skip(processGroupSkip);
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const previousOmp = process.env.OMP_NUM_THREADS;
  const previousMkl = process.env.MKL_NUM_THREADS;
  process.env.OMP_NUM_THREADS = '7';
  process.env.MKL_NUM_THREADS = '9';
  t.after(() => {
    if (previousOmp === undefined) delete process.env.OMP_NUM_THREADS;
    else process.env.OMP_NUM_THREADS = previousOmp;
    if (previousMkl === undefined) delete process.env.MKL_NUM_THREADS;
    else process.env.MKL_NUM_THREADS = previousMkl;
  });
  await writeFile(
    f.config.retrievalScript,
    `#!/usr/bin/env node
import { readFile, rename, writeFile } from 'node:fs/promises';
const requestPath = process.argv[process.argv.indexOf('--request') + 1];
await readFile(requestPath, 'utf8');
const report = requestPath + '.environment.json';
await writeFile(report + '.tmp', JSON.stringify({
  omp: process.env.OMP_NUM_THREADS,
  mkl: process.env.MKL_NUM_THREADS,
}));
await rename(report + '.tmp', report);
setInterval(() => {}, 1000);
`,
  );
  const parent = new AbortController();
  const cancelled = new Error('Cancel inherited-thread worker');
  const pending = retrieveStaticKnowledge(
    [issue],
    { ...f.config, timeoutMs: 0 },
    f.context.extend({ signal: parent.signal }),
  );
  const rejected = assert.rejects(pending, (error) => error === cancelled);
  try {
    const environmentPath = join(
      f.context.directory,
      'retrieval/request.json.environment.json',
    );
    const deadline = Date.now() + 5000;
    let environment: unknown;
    while (environment === undefined) {
      try {
        environment = JSON.parse(await readFile(environmentPath, 'utf8'));
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'ENOENT'
          )
        )
          throw error;
        if (Date.now() >= deadline)
          throw new Error('Retrieval worker did not report its environment');
        await delay(10);
      }
    }
    assert.deepEqual(environment, { omp: '7', mkl: '9' });
  } finally {
    parent.abort(cancelled);
    await rejected;
  }
  const processEvidence = object(
    JSON.parse(
      await readFile(
        join(f.context.directory, 'retrieval/process.json'),
        'utf8',
      ),
    ),
  );
  assert.equal(processEvidence.cleanup, 'confirmed');
  const pid = processEvidence.pid;
  assert.equal(typeof pid, 'number');
  if (typeof pid !== 'number') throw new Error('Missing retrieval process PID');
  await waitForProcessExit(pid);
});

test('worker failure, malformed identity and explicitly excessive logs never become retrieval misses', async (t) => {
  if (processGroupSkip) return t.skip(processGroupSkip);
  for (const mode of ['exit', 'wrong-identity', 'oversize']) {
    const f = await fixture(mode);
    t.after(() => rm(f.directory, { recursive: true, force: true }));
    await assert.rejects(
      retrieveStaticKnowledge(
        [issue],
        { ...f.config, ...(mode === 'oversize' ? { maxLogBytes: 65536 } : {}) },
        f.context,
      ),
      /worker|identity|output|log/i,
    );
  }
});

test('retrieval preserves large authorized JSON and worker logs when no byte limits are configured', async (t) => {
  if (processGroupSkip) return t.skip(processGroupSkip);
  const f = await fixture('large');
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  await writeFile(
    f.config.identityFile,
    (await readFile(f.config.identityFile, 'utf8')) +
      ' '.repeat(2 * 1024 * 1024),
  );
  const worker = await readFile(f.config.retrievalScript, 'utf8');
  await writeFile(
    f.config.retrievalScript,
    worker.replace(
      "await writeFile(args[args.indexOf('--response')+1],JSON.stringify(result));",
      "process.stdout.write('x'.repeat(100000));process.stderr.write('y'.repeat(100000));await writeFile(args[args.indexOf('--response')+1],JSON.stringify(result)+' '.repeat(2*1024*1024));",
    ),
  );
  const result = await retrieveStaticKnowledge(
    [{ ...issue, issue_summary: 'q'.repeat(2 * 1024 * 1024) }],
    { ...f.config, timeoutMs: 0 },
    f.context,
  );
  assert.deepEqual(result.matches, []);
  const folder = join(f.context.directory, 'retrieval');
  assert.equal((await readFile(join(folder, 'stdout.log'))).byteLength, 100000);
  assert.equal((await readFile(join(folder, 'stderr.log'))).byteLength, 100000);
  assert.ok(
    (await readFile(join(folder, 'response.json'))).byteLength >
      2 * 1024 * 1024,
  );
  assert.equal(
    JSON.parse(await readFile(join(folder, 'process.json'), 'utf8')).cleanup,
    'confirmed',
  );
});

test('retrieval honors an explicit JSON byte ceiling before launching its worker', async (t) => {
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  await assert.rejects(
    retrieveStaticKnowledge(
      [issue],
      { ...f.config, maxPayloadBytes: 10 },
      f.context,
    ),
    /maxPayloadBytes/,
  );
  await assert.rejects(
    readFile(join(f.context.directory, 'retrieval/process.json')),
    /ENOENT/,
  );
});

test('timeout and cancellation close the worker before retrieval rejects', async (t) => {
  if (processGroupSkip) return t.skip(processGroupSkip);
  for (const cancel of [false, true]) {
    const f = await fixture('hang');
    t.after(() => rm(f.directory, { recursive: true, force: true }));
    const controller = new AbortController();
    const promise = retrieveStaticKnowledge(
      [issue],
      { ...f.config, timeoutMs: cancel ? 2000 : 150 },
      f.context.extend({ signal: controller.signal }),
    );
    const timer = cancel
      ? setTimeout(() => controller.abort(new Error('explicit cancel')), 150)
      : null;
    try {
      await assert.rejects(promise, /timeout|cancel/i);
    } finally {
      if (timer) clearTimeout(timer);
    }
    const evidence = JSON.parse(
      await readFile(
        join(f.context.directory, 'retrieval/process.json'),
        'utf8',
      ),
    );
    assert.equal(evidence.cleanup, 'confirmed');
    await waitForProcessExit(evidence.pid);
  }
});

for (const [mode, timeoutMs, expectedExitCode] of [
  ['descendant-success', 0, 0],
  ['descendant-exit', 3000, 7],
  ['descendant-hang', 3000, null],
] as const) {
  test(`retrieval cleans up inherited log pipes and reports ${mode}`, async (t) => {
    if (processGroupSkip) return t.skip(processGroupSkip);
    const f = await fixture(mode);
    t.after(() => rm(f.directory, { recursive: true, force: true }));
    const promise = retrieveStaticKnowledge(
      [issue],
      { ...f.config, timeoutMs },
      f.context.extend({ signal: AbortSignal.timeout(6000) }),
    );
    if (mode === 'descendant-hang') await assert.rejects(promise, /timeout/);
    else if (mode === 'descendant-exit')
      await assert.rejects(promise, /exited 7: worker failed/);
    else await promise;
    const directory = join(f.context.directory, 'retrieval');
    const evidence = JSON.parse(
      await readFile(join(directory, 'process.json'), 'utf8'),
    );
    assert.equal(evidence.cleanup, 'confirmed');
    assert.equal(evidence.exitCode, expectedExitCode);
    const pid = Number(
      await readFile(join(directory, 'descendant.pid'), 'utf8'),
    );
    try {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
      assert.equal(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0], 'Z');
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      )
        throw error;
    }
  });
}

for (const termination of ['cancellation', 'timeout', 'root exit']) {
  test(`${termination} releases pipes held outside the group after the worker exits`, async (t) => {
    if (processGroupSkip) return t.skip(processGroupSkip);
    const f = await fixture();
    t.after(() => rm(f.directory, { recursive: true, force: true }));
    const pids = join(f.directory, 'pids.json');
    await writeFile(
      f.config.retrievalScript,
      `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { writeFileSync, renameSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true });
child.unref();
const path = ${JSON.stringify(pids)};
writeFileSync(path + '.tmp', JSON.stringify({ root: process.pid, child: child.pid }));
renameSync(path + '.tmp', path);
${termination === 'timeout' ? 'setInterval(() => {}, 1000);' : ''}
`,
    );
    const controller = new AbortController();
    const reason = new Error('Cancel retrieval after worker exit');
    const result = retrieveStaticKnowledge(
      [issue],
      { ...f.config, timeoutMs: termination === 'timeout' ? 2000 : 0 },
      f.context.extend({ signal: controller.signal }),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    let escaped: number | undefined;
    try {
      await t.waitFor(
        async () => {
          const ids = JSON.parse(await readFile(pids, 'utf8'));
          escaped = ids.child;
          assert.throws(() => process.kill(ids.root, 0), /ESRCH/);
          return true;
        },
        { timeout: 10000 },
      );
      if (termination === 'cancellation') controller.abort(reason);
      const evidence = await t.waitFor(
        async () =>
          JSON.parse(
            await readFile(
              join(f.context.directory, 'retrieval/process.json'),
              'utf8',
            ),
          ),
        { timeout: 6000 },
      );
      assert.equal(evidence.cleanup, 'unknown');
      assert.equal(evidence.exitCode, termination === 'timeout' ? null : 0);
      if (termination === 'cancellation') assert.equal(await result, reason);
      else assert.match(String(await result), /cleanup unknown/);
    } finally {
      if (escaped) process.kill(escaped, 'SIGKILL');
      controller.abort(reason);
      await result;
    }
  });
}

test('a large failing worker keeps full stderr on disk and reports its diagnostic tail', async (t) => {
  if (processGroupSkip) return t.skip(processGroupSkip);
  const f = await fixture();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  await writeFile(
    f.config.retrievalScript,
    `#!/usr/bin/env node
process.stderr.write('initial diagnostic\\n' + 'x'.repeat(256 * 1024) + '\\nfinal diagnostic\\n', () => process.exit(7));
`,
  );
  await assert.rejects(
    retrieveStaticKnowledge([issue], f.config, f.context),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /exited 7/);
      assert.match(error.message, /stderr\.log/);
      assert.doesNotMatch(error.message, /initial diagnostic/);
      assert.match(error.message, /final diagnostic$/);
      return true;
    },
  );
  assert.equal(
    await readFile(join(f.context.directory, 'retrieval/stderr.log'), 'utf8'),
    'initial diagnostic\n' + 'x'.repeat(256 * 1024) + '\nfinal diagnostic\n',
  );
});
