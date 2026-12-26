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
import { getLogger } from '@logtape/logtape';
import fs from 'node:fs';
import {
  access,
  open,
  readFile,
  readdir,
  realpath,
  type FileHandle,
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { MemoryTools } from '../../src/runtime/evolution/memory-tools.js';
import { memoryProjection } from '../../src/runtime/evolution/memory-visibility.js';
import { deliverAgentTask } from '../../src/runtime/services/agent-execution/delivery.js';
import { executeAgentRound } from '../../src/runtime/services/agent-execution/execute-round.js';
import { runtimeTools } from '../../src/runtime/services/agent-execution/runtime-tools.js';
import { ToolFiles } from '../../src/runtime/services/agent-execution/tool-files.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import { object, string } from '../../src/shared/json.js';
import { compileSchema } from '../../src/shared/schema.js';
import {
  agentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';

test('a partial tool file does not block a retry or a different ref in the same round', async (t) => {
  const f = await agentFixture();
  t.after(f.close);
  const cwd = await realpath(f.directory);
  const probe = await open(join(cwd, 'probe'), 'wx');
  const prototype: FileHandle = Object.getPrototypeOf(probe);
  await probe.close();
  const error = Object.assign(new Error('write failed'), { code: 'ENOSPC' });
  t.mock.method(
    prototype,
    'writeFile',
    async function (this: FileHandle) {
      await this.write('partial');
      throw error;
    },
    { times: 1 },
  );
  await using files = new ToolFiles(f.context);
  const publish = (key: string) => files.publish(cwd, key, key);
  await assert.rejects(publish('first'), (cause) => cause === error);
  const first = join(cwd, await publish('first'));
  const second = join(cwd, await publish('second'));
  assert.equal(await readFile(first, 'utf8'), 'first');
  assert.equal(await readFile(second, 'utf8'), 'second');
  assert.equal((await readdir(dirname(first))).length, 2);
});

for (const outcome of ['unknown', 'success']) {
  test(
    'tool file cleanup failure after Agent ' +
      outcome +
      ' preserves the delivery state',
    async (t) => {
      const f = await agentFixture();
      t.after(f.close);
      const lib = new ExperienceLibrary(f.manager.directory, 'fixture');
      const ref = lib.saveMaterial({
        name: 'file',
        view: 'execution',
        text: 'evidence',
      });
      const memory = new MemoryTools({
        role: 'consumer',
        lib,
        config: { evidenceView: 'execution', maxMaterialBytes: 1024 },
      });
      memory.grant({ evidence: [ref] });
      const primary = Object.assign(new Error('Agent may still be running'), {
        status: 'unknown',
      });
      const cleanup = Object.assign(new Error('cleanup denied'), {
        code: 'EIO',
      });
      const warnings = t.mock.method(
        getLogger(['arsi', 'runtime', 'cleanup']),
        'warn',
      );
      let copy = '';
      const remove = fs.promises.rm;
      const mock = t.mock.method(
        fs.promises,
        'rm',
        async (...args: Parameters<typeof remove>) => {
          if (copy && args[0] === dirname(copy)) throw cleanup;
          await remove(...args);
        },
      );
      syncBuiltinESMExports();
      try {
        const pending = deliverAgentTask(
          {
            async execute(input, scope) {
              const file = object(
                await scope.callAgentTool('material_path', { ref }),
              );
              copy = join(string(object(input).cwd), string(file.path));
              if (outcome === 'unknown') throw primary;
              return { text: 'ok' };
            },
          },
          { ...f.request, tools: memory.tools },
          f.context.extend({ [runtimeTools]: memory }),
        );
        await assert.rejects(
          pending,
          (cause) => cause === (outcome === 'unknown' ? primary : cleanup),
        );
        const state = await f.context.facts.read(
          'agent-delivery',
          f.context.callId,
        );
        if (outcome === 'unknown') {
          assert.equal(state.phase, 'running');
          assert.equal(await readFile(copy, 'utf8'), 'evidence');
          assert.equal(warnings.mock.callCount(), 1);
          const args: readonly unknown[] = warnings.mock.calls[0]!.arguments;
          assert.equal(object(args[1]).code, 'EIO');
        } else {
          assert.equal(state.phase, 'settled');
          assert.equal(state.checkpoint, null);
          await assert.rejects(access(copy), { code: 'ENOENT' });
        }
      } finally {
        mock.mock.restore();
        syncBuiltinESMExports();
      }
    },
  );
}

for (const outcome of ['success', 'failure', 'cancelled']) {
  test(
    'Memory supplies only visible sanitized files and removes them on ' +
      outcome,
    async (t) => {
      const f = await agentFixture();
      t.after(f.close);
      const cwd = await realpath(f.directory);
      const before = await readdir(cwd);
      const controller = new AbortController();
      const lib = new ExperienceLibrary(f.manager.directory, 'imported');
      const credential = 'fixture-access-value';
      mockAgentEnvironment(t, { ARSI_TEST_SECRET: credential });
      const original = {
        name: '../' + credential,
        view: 'execution',
        text: JSON.stringify(
          {
            value: 'visible detail',
            hidden: { visibility: 'private', value: 'unavailable' },
            apiKey: 'test-key',
            other: credential,
          },
          null,
          2,
        ),
      } as const;
      const ref = lib.saveMaterial(original);
      const restricted = lib.saveMaterial({ ...original, view: 'training' });
      const ungranted = lib.saveMaterial({ ...original, text: 'ungranted' });
      const memory = new MemoryTools({
        role: 'consumer',
        config: { evidenceView: 'execution', maxMaterialBytes: 1 },
        lib,
      });
      memory.grant({ evidence: [ref, restricted] });
      const context = f.context.extend({
        [runtimeTools]: memory,
        agentProject: cwd,
        signal: controller.signal,
      });
      let copy: string | undefined;
      const pending = executeAgentRound(
        {
          async execute(_input, scope) {
            await assert.rejects(
              scope.callAgentTool('material_path', { ref: ungranted }),
              /restricted/,
            );
            await assert.rejects(
              scope.callAgentTool('material_path', { ref: restricted }),
              /evidence.view/,
            );
            await assert.rejects(
              scope.callAgentTool('material_path', { ref, path: '../outside' }),
            );
            await assert.rejects(
              scope.callAgentTool('memory_write', {}),
              /Unknown Agent tool/,
            );
            assert.deepEqual(await readdir(cwd), before);
            const file = object(
              await scope.callAgentTool('material_path', { ref }),
            );
            assert.equal(file.ref, ref);
            assert.doesNotMatch(
              JSON.stringify(file),
              /fixture-access-value|visible detail/,
            );
            copy = join(cwd, string(file.path));
            const trace = memoryProjection(
              {
                result: JSON.stringify(file),
                command: 'read ' + string(file.path).replaceAll('/', '\\'),
              },
              'execution',
            );
            assert.doesNotMatch(JSON.stringify(trace), /\.arsi-materials-/);
            assert.match(JSON.stringify(trace), /temporary material/);
            assert.ok(JSON.stringify(trace).includes(ref));
            const content = await readFile(copy, 'utf8');
            assert.match(content, /visible detail/);
            assert.doesNotMatch(
              content,
              /test-key|unavailable|fixture-access-value/,
            );
            assert.equal(file.bytes, Buffer.byteLength(content));
            assert.deepEqual(
              await scope.callAgentTool('material_path', { ref }),
              file,
            );
            if (outcome === 'failure') throw new Error('Fixture failure');
            if (outcome === 'cancelled') {
              controller.abort(new Error('Fixture cancelled'));
              await scope.callAgentTool('material_path', { ref });
            }
            return { text: 'ok' };
          },
        },
        { ...f.request, cwd, tools: memory.tools },
        context,
        new Map(
          memory.tools.map((tool) => [
            tool.name,
            compileSchema(tool.inputSchema, tool.name),
          ]),
        ),
        [],
      );
      if (outcome === 'success')
        assert.deepEqual(await pending, { text: 'ok' });
      else await assert.rejects(pending, new RegExp('Fixture ' + outcome));
      assert.ok(copy);
      await assert.rejects(access(copy), { code: 'ENOENT' });
      assert.deepEqual(await readdir(cwd), before);
      assert.deepEqual(lib.material(ref), original);
    },
  );
}
