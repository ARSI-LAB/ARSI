import type { FactStore, JsonObject } from '../contracts/index.js';

export async function optionalFact(
  facts: Pick<FactStore, 'read'>,
  kind: string,
  id: string,
): Promise<JsonObject | null> {
  try {
    return await facts.read(kind, id);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return null;
    throw error;
  }
}
