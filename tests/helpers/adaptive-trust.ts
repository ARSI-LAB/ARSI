import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import type { JsonObject } from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';
import { managerFixture } from './manager-fixture.js';

export function processRuntime(): JsonObject {
  return {
    maxAddedBindings: 1,
    workerTimeoutSeconds: 20,
    added: { services: [], invoke: [] },
    execution: { trust: 'cooperative', minimumIsolation: ['separateProcess'] },
  };
}
export async function trustFixture(
  patch: JsonObject,
  start = () => {},
): Promise<Awaited<ReturnType<typeof managerFixture>>> {
  const f = await managerFixture(async () => ({ ok: true }), {
    initialize: async () => {
      start();
    },
  });
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  await writeFile(
    path,
    stringify({ ...object(parse(await readFile(path, 'utf8'))), ...patch }),
  );
  return f;
}
