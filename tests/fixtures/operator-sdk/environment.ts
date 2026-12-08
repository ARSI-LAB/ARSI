import { after, before, type TestContext } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type {
  ArtifactStore,
  JsonObject,
} from '../../../src/contracts/index.js';
import { object, string } from '../../../src/shared/json.js';

// Allow the synthetic device worker to start on a busy CI host.
export const operatorFixtureTimeouts = {
  verifySeconds: 60,
  taskSeconds: 120,
} as const;

/** Surface native SDK failures before the test removes its temporary artifacts. */
export async function reportFailedAssessments(
  t: TestContext,
  artifacts: ArtifactStore,
  measurements: JsonObject[] | Promise<JsonObject[]>,
): Promise<void> {
  try {
    for (const measurement of await measurements) {
      if (measurement.status === 'succeeded') continue;
      const native = object(
        await artifacts.readJson(string(measurement.diagnosticsRef)),
      );
      const records = object(native.snapshot ?? {}).records;
      if (!Array.isArray(records)) continue;
      for (const record of records) {
        const { executionStatus, cleanupStatus, errors, verdict } =
          object(record);
        t.diagnostic(
          JSON.stringify({
            exitCode: native.exitCode,
            executionStatus,
            cleanupStatus,
            errors,
            error: verdict && object(object(verdict).details ?? {}).error,
          }),
        );
      }
    }
  } catch (error) {
    t.diagnostic(`Could not read Operator SDK diagnostics: ${error}`);
  }
}

/** Keep SDK tests independent of the developer's network configuration. */
export function useOperatorSdkTestEnvironment(): void {
  let directory: string | undefined;
  let previous: string | undefined;
  before(async () => {
    previous = process.env.EVALUATOR_NETWORK_CONFIG;
    directory = await mkdtemp(join(tmpdir(), 'rsi-operator-sdk-environment-'));
    const network = join(directory, 'network.yaml');
    await writeFile(network, '{}\n');
    process.env.EVALUATOR_NETWORK_CONFIG = network;
  });
  after(async () => {
    if (previous === undefined) delete process.env.EVALUATOR_NETWORK_CONFIG;
    else process.env.EVALUATOR_NETWORK_CONFIG = previous;
    if (directory) await rm(directory, { recursive: true, force: true });
  });
}
