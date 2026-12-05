import assert from 'node:assert/strict';
import test from 'node:test';
import { configureCliLogging } from '../../src/entries/cli/logging/index.js';
import { dshDefinition } from '../../src/plugins/agent-dsh/index.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { string } from '../../src/shared/json.js';
import { parseCallTrace } from '../../web/api/observation-client.js';
import { traceRows } from '../../web/features/experiments/trace-model.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('a DSH supplement keeps both replies and tool calls visible on the same Agent call', async (t) => {
  const fixture = await managerFixture(
    async (context) => {
      const cwd = await prepareAgentProject(context, 'test', {}, [], []);
      return context
        .extend({
          async runAgentProcess(spec, consume) {
            const supplement = spec.args.includes('--session-id');
            const sessionId = 'same-session';
            const tool = supplement ? 'Write' : 'Read';
            const text = supplement ? 'Finished repair.' : 'Partial reply.';
            for (const event of [
              { type: 'session', sessionId },
              { type: 'tool_call', callId: 't1', tool, input: {} },
              {
                type: 'tool_result',
                callId: 't1',
                result: tool,
                status: 'completed',
              },
              { type: 'final', sessionId, text, reason: { kind: 'completed' } },
            ])
              await consume(JSON.stringify(event), () => {});
          },
        })
        .invokeAgent(
          'agent',
          { cwd, message: 'Repair the candidate.' },
          {
            missingDelivery: (_calls, text) =>
              text === 'Partial reply.' ? 'Finish the repair.' : undefined,
          },
        );
    },
    {
      plugins: [dshDefinition],
      bindings: {
        agent: {
          plugin: dshDefinition.id,
          config: { executable: process.execPath },
        },
      },
    },
  );
  t.after(fixture.dispose);
  const logging = configureCliLogging(true);
  t.after(logging.dispose);
  const progress: string[] = [];
  t.after(
    logging.takeTerminal(
      () => {},
      (task) => {
        if (task?.detail) progress.push(task.detail);
      },
    ),
  );
  const result = await logging.run({ noLogFile: true }, fixture.run, {
    command: 'run',
  });
  assert.equal(result.status, 'succeeded');
  const { facts, artifacts, directory } = fixture.manager;
  const receipt = (await facts.list('calls')).find(
    (call) => call.bindingId === 'agent',
  )!;
  const query = new ObservationQueries(facts, artifacts, directory);
  const trace = parseCallTrace(
    await query.callTrace('test', string(receipt.callId)),
  );
  const rows = traceRows(trace.items).filter((row) => row.kind !== 'event');
  assert.deepEqual(
    rows.map((r) => [r.runId, r.sessionId, r.title, r.body ?? r.result]),
    [
      ['main', 'same-session', 'Read', 'Read'],
      ['main', 'same-session', 'Final response', 'Partial reply.'],
      ['main', 'same-session', 'Write', 'Write'],
      ['main', 'same-session', 'Final response', 'Finished repair.'],
    ],
  );
  const firstFinal = progress.indexOf('finalizing');
  assert.ok(firstFinal >= 0);
  assert.ok(
    progress
      .slice(firstFinal + 1)
      .some((detail) => detail.includes('tool Write')),
  );
});
