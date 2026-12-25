import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildPlugin,
  verifyPluginArtifact,
} from '../../src/runtime/services/plugin-execution/build.js';
import { pluginExecutor } from '../../src/runtime/services/plugin-execution/executor.js';
import { digest } from '../../src/shared/json.js';
const files = {
  'index.ts': `import type {OperationDefinition} from 'arsi/contracts';
export default {
 id:'example.probe',contract:{id:'contract.probe',input_schema:{type:'string'},output_schema:{type:'number'}},
 configSchema:{type:'object'},capabilities:{services:[]},
 async create(){return {async execute(input){ if(input==='hang')await new Promise(()=>{}); return process.pid; },async dispose(){}}}
} satisfies OperationDefinition;`,
  'tests/load.test.ts':
    'export default async function test(){ if(process.env.RSI_PRIVATE_MARKER)throw new Error("credential leaked") }',
};
const signal = new AbortController().signal;
const scope = {
  binding: 'probe',
  experimentId: 'test',
  config: {},
  timeoutMs: 3000,
};
test('I04 seals only the tested input and loads outside the host', async (t) => {
  process.env.RSI_PRIVATE_MARKER = 'host-only';
  t.after(() => {
    delete process.env.RSI_PRIVATE_MARKER;
  });
  const artifact = await buildPlugin({ files }, signal);
  assert.equal(artifact.sourceDigest, digest(files));
  assert.ok(artifact.map.length > 0);
  const worker = await pluginExecutor.prepare(artifact, scope, signal);
  t.after(() => worker.dispose());
  const pid = await worker.execute({ id: 'a', input: 'pid', signal });
  assert.equal(pid, worker.pid);
  assert.notEqual(pid, process.pid);
  assert.equal(worker.digest, artifact.digest);
  await assert.rejects(
    worker.execute({
      id: 'timeout',
      input: 'hang',
      signal: AbortSignal.timeout(40),
    }),
    /timeout/i,
  );
  await assert.rejects(
    pluginExecutor.prepare(
      artifact,
      { ...scope, execution: { trust: 'untrusted', minimumIsolation: [] } },
      signal,
    ),
    /insufficient isolation/,
  );
  await assert.rejects(
    pluginExecutor.prepare(artifact, scope, AbortSignal.abort()),
    /abort/i,
  );
  await assert.rejects(worker.execute({ id: 'b', input: 3, signal }), /input/);
  assert.throws(
    () => verifyPluginArtifact({ ...artifact, code: artifact.code + ' ' }),
    /digest/,
  );
  assert.throws(
    () =>
      verifyPluginArtifact({
        ...artifact,
        files: { ...files, 'index.ts': 'changed' },
      }),
    /digest/,
  );
  await worker.dispose();
  await worker.dispose();
});
test('a temporary directory alias does not change a rebuilt plugin digest', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'plugin-build-'));
  const variable = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const previous = process.env[variable];
  t.after(async () => {
    if (previous === undefined) delete process.env[variable];
    else process.env[variable] = previous;
    await rm(root, { recursive: true, force: true });
  });
  const directory = join(root, 'build');
  const alias = join(root, 'alias');
  await mkdir(directory);
  await symlink(directory, alias, 'junction');
  process.env[variable] = directory;
  const original = await buildPlugin({ files }, signal);
  process.env[variable] = alias;
  const rebuilt = await buildPlugin({ files }, signal);
  assert.equal(rebuilt.digest, original.digest);
});

test('build rejects invalid paths, type errors, test failures, and aborted calls', async () => {
  await assert.rejects(
    buildPlugin({ files: { ...files, '../escape.ts': 'bad' } }, signal),
    /path/,
  );
  await assert.rejects(
    buildPlugin(
      { files: { ...files, 'index.ts': 'const n:number = "str";' } },
      signal,
    ),
    /index.ts.*2322/,
  );
  await assert.rejects(
    buildPlugin(
      {
        files: {
          ...files,
          'tests/load.test.ts':
            'export default function test(){throw new Error("test failed")}',
        },
      },
      signal,
    ),
    /test failed/,
  );
  await assert.rejects(buildPlugin({ files }, AbortSignal.abort()), /abort/i);
});
