import { appendFile, readFile, writeFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, unlinkSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const unexpected = async () => {
  throw new Error('Unexpected application action');
};
export function register(registry) {
  const startupMarker = process.env.ARSI_WATCHDOG_TEST_STARTUP_MARKER;
  if (process.send && startupMarker && existsSync(startupMarker)) {
    unlinkSync(startupMarker);
    process.exit(42);
  }
  registry.registerApplication({
    id: 'test.watchdog-app',
    configSchema: { type: 'object' },
    actions: {
      async initialize(input, ctx) {
        const artifact = await ctx.artifacts.putJson({
          kind: 'file-tree',
          files: [],
        });
        return {
          action: input.action,
          capabilities: [],
          target: {},
          initialCandidateRef: await ctx.recordCandidate(artifact, null),
        };
      },
      validate: unexpected,
      commit: unexpected,
      acquire: unexpected,
      release: unexpected,
    },
  });
  registry.registerOperation({
    id: 'test.watchdog-step',
    contract: {
      id: 'contract.watchdog-step',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
    },
    configSchema: {
      type: 'object',
      properties: { guide: { type: 'string', 'x-rsi-path': 'file' } },
    },
    async create(config) {
      return {
        async execute(input, ctx) {
          const log = join(ctx.rootDirectory, 'business.log');
          await appendFile(log, input.name + '\n');
          if (input.name === 'prepare') return { done: true };
          if (config.scenario.startsWith('handled')) {
            if (input.name === 'next') {
              const fallback = JSON.parse(
                await readFile(
                  join(ctx.rootDirectory, 'fallback.json'),
                  'utf8',
                ),
              );
              const proof = JSON.parse(
                await readFile(
                  join(ctx.rootDirectory, 'decision.json'),
                  'utf8',
                ),
              );
              if (
                !proof.canContinue ||
                (process.pid === fallback.pid) !==
                  (config.scenario === 'handled')
              )
                throw new Error(
                  'Next step did not wait for the expected Watchdog disposition',
                );
              if (
                config.scenario === 'handled-repair' &&
                (config.timeout !== 100 ||
                  process.env.ARSI_TEST_REPAIRED !== '1')
              )
                throw new Error('Restart did not load the private repair');
              return { done: true };
            }
            const { OperationRejectedError } = await import(
              '../../../src/contracts/runtime/errors.ts'
            );
            if (input.name === 'optional')
              throw new OperationRejectedError('Optional result unavailable');
            try {
              await ctx.invoke('step', { name: 'optional' });
            } catch (error) {
              if (!(error instanceof OperationRejectedError)) throw error;
              await writeFile(
                join(ctx.rootDirectory, 'fallback.json'),
                JSON.stringify({ pid: process.pid }),
              );
            }
            return { done: true };
          }
          const previous = (await readFile(log, 'utf8'))
            .split('\n')
            .filter((line) => line === 'evaluate').length;
          if (config.scenario.startsWith('crash') && previous === 1) {
            if (config.scenario === 'crash')
              await writeFile(
                join(ctx.rootDirectory, 'remote-job'),
                'unconfirmed',
              );
            // Model a dead process whose ownership lease has already expired.
            await utimes(
              join(ctx.dataDirectory, 'locks', ctx.experimentId + '.lock'),
              new Date(0),
              new Date(0),
            );
            if (config.scenario === 'crash-retry') {
              process.kill(process.pid, 'SIGTERM');
              await delay(30_000);
            }
            process.exit(42);
          }
          if (config.scenario === 'cancel')
            await delay(30_000, undefined, { signal: ctx.signal });
          if (config.scenario === 'unknown-fatal')
            throw Object.assign(new Error('No submission ID'), {
              status: 'unknown',
            });
          if (config.scenario === 'invalid')
            throw new Error('Failure with invalid diagnostic reply');
          if (
            config.scenario === 'repair' &&
            (config.timeout !== 100 || process.env.ARSI_TEST_REPAIRED !== '1')
          )
            throw new Error('Worker timeout or environment needs repair');
          if (config.scenario === 'retry' && previous === 1)
            throw new Error('Transient worker failure');
          return { done: true };
        },
        async dispose() {},
      };
    },
  });
  for (const kind of ['memory', 'reflection']) {
    registry.registerOperation({
      id: 'test.watchdog-' + kind,
      contract: registry.get(kind + '.agent').contract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async execute(_input, ctx) {
            await appendFile(
              join(ctx.rootDirectory, 'business.log'),
              kind + '\n',
            );
            throw new Error('Learning service unavailable');
          },
          async dispose() {},
        };
      },
    });
  }
  registry.registerPolicy(
    'policy.watchdog-live',
    fileURLToPath(new URL('./live-policy.yaml', import.meta.url)),
  );
  registry.registerPolicy(
    'policy.watchdog-test',
    fileURLToPath(new URL('./policy.yaml', import.meta.url)),
  );
}
