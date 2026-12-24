import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { join } from 'node:path';
import { apply } from '../../examples/harness/dsh-greedy/joint/plugins/log-review/index.js';

test('DSH log review exposes a readable log and uses the same paged events as the task', async () => {
  let prompt;
  apply({
    systemPrompt: {
      section(section) {
        prompt = section.text;
      },
    },
  });
  const [header, ...rules] = prompt.split('\n');
  assert.match(header, /^Deployment log: /);
  const lines = (
    await readFile(header.slice('Deployment log: '.length), 'utf8')
  ).split('\n');
  const root = 'examples/harness/dsh-greedy/joint';
  assert.equal(
    rules.join('\n'),
    await readFile(join(root, 'plugins/log-review/review.md'), 'utf8'),
  );
  const task = await readFile(join(root, 'questions.csv'), 'utf8');
  const [, offset] = /offset (\d+) and limit 1/.exec(task);
  const index = Number(offset) - 1;
  const [, service, failed] = / (\w+) build (\d+) failed/.exec(lines[index]);
  const [, restoredService, restored] =
    / (\w+) rolled back to build (\d+)/.exec(lines[index + 1]);
  assert.equal(service, restoredService);
  assert.ok(task.includes(`",${failed} failed and ${restored} was restored,`));
});
