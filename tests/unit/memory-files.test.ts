import assert from 'node:assert/strict';
import { access, readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { MemoryTools } from '../../src/runtime/evolution/memory-tools.js';
import { memoryProjection } from '../../src/runtime/evolution/memory-visibility.js';
import { executeAgentRound } from '../../src/runtime/services/agent-execution/execute-round.js';
import { runtimeTools } from '../../src/runtime/services/agent-execution/runtime-tools.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import { object, string } from '../../src/shared/json.js';
import { compileSchema } from '../../src/shared/schema.js';
import {
  agentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';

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
