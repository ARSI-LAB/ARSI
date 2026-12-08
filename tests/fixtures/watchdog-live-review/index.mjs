import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OperationRejectedError } from '../../../src/contracts/runtime/errors.ts';

export function register(registry) {
  registry.registerOperation({
    id: 'test.watchdog-budget-step',
    contract: registry.get('test.watchdog-step').contract,
    configSchema: { type: 'object' },
    async create(config) {
      return {
        async execute({ name }, ctx) {
          if (name === 'optional')
            throw new OperationRejectedError('Optional result unavailable');
          if (name === 'evaluate') {
            try {
              await ctx.invoke('step', { name: 'optional' });
            } catch (error) {
              if (!(error instanceof OperationRejectedError)) throw error;
            }
            if (config.scenario === 'operations')
              await ctx.invoke('step', { name: 'exceeds-budget' });
          }
          return { name, pid: process.pid };
        },
        async dispose() {},
      };
    },
  });
  registry.registerOperation({
    id: 'test.watchdog-budget-agent',
    contract: registry.get('agent.pi').contract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute({ cwd }, ctx) {
          const { incident, userInstructions } = JSON.parse(
            await readFile(join(cwd, 'incident.json'), 'utf8'),
          );
          if (incident.canContinue) {
            await writeFile(
              join(ctx.rootDirectory, 'live-diagnosis-started'),
              JSON.stringify({ incidentId: incident.id, pid: process.pid }),
            );
            ctx.signal.throwIfAborted();
            await once(ctx.signal, 'abort');
            ctx.signal.throwIfAborted();
          }
          const report = {
            decision: 'blocked',
            reason: 'Budget exhausted',
            actions: [],
            evidence: [],
          };
          if (
            incident.budgetMetric !== 'elapsedWallMs' ||
            userInstructions !== 'Allow five minutes.'
          )
            return { text: JSON.stringify(report) };
          const settings = join(cwd, 'settings');
          const path = join(settings, 'recipe.yaml');
          const recipe = JSON.parse(await readFile(path, 'utf8'));
          recipe.budget.elapsedWallMs = 300_000;
          await writeFile(path, JSON.stringify(recipe));
          const artifactRef = await ctx.artifacts.capture(settings);
          const snapshotRef = await ctx.artifacts.putJson({
            items: [{ artifactRef, reason: 'Allowed wall budget' }],
          });
          return {
            text: JSON.stringify({
              decision: 'retry',
              reason:
                'The authorized wall budget covers the remaining local step',
              actions: ['Raised the private wall budget to five minutes'],
              evidence: [
                'incident.json records elapsedWallMs after the handled step completed',
              ],
            }),
            snapshotRef,
          };
        },
        async dispose() {},
      };
    },
  });
}
