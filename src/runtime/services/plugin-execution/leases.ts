import { randomUUID } from 'node:crypto';
import type { JsonObject } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
/** Keep callback closures in the worker. Only a one-use token crosses the transport. */
export class Callbacks {
  private readonly active = new Map<
    string,
    { session: string; use: (execution: JsonObject) => Promise<void> }
  >();
  async withInstance<T>(
    session: string,
    request: (token: string) => Promise<unknown>,
    use: (execution: JsonObject) => Promise<T>,
  ): Promise<T> {
    const token = randomUUID();
    let result: T | undefined,
      used = false;
    this.active.set(token, {
      session,
      use: async (execution) => {
        result = await use(execution);
        used = true;
      },
    });
    try {
      await request(token);
      if (!used) throw new Error('Instance callback was not delivered');
      return result!;
    } finally {
      this.active.delete(token);
    }
  }
  async deliver(data: JsonObject): Promise<void> {
    const token = string(data.token),
      entry = this.active.get(token);
    if (!entry || entry.session !== data.session)
      throw new Error('Expired instance callback');
    this.active.delete(token);
    await entry.use(object(data.execution));
  }
}
