import { randomUUID } from 'node:crypto';
import { json, object, string } from '../../../shared/json.js';
import type { JsonValue } from '../../../contracts/json.js';
export const apiVersion = 'arsi.worker/v2';
function bounded(value: unknown): void {
  if (Buffer.byteLength(JSON.stringify(value)) > 8 * 1024 * 1024)
    throw new Error('Worker RPC message size exceeded');
}
type Handler = (
  method: string,
  data: JsonValue,
  signal: AbortSignal,
) => Promise<JsonValue>;
type Reply = {
  resolve: (result: JsonValue) => void;
  reject: (error: Error) => void;
};
type Transport = (message: Record<string, JsonValue>) => void;
/** One endpoint per process. Scope incoming requests to this connection and cancel on loss. */
export class Peer {
  private readonly pending = new Map<string, Reply>();
  private readonly incoming = new Map<string, AbortController>();
  private closed?: Error;
  constructor(
    private readonly send: Transport,
    private readonly handle: Handler,
  ) {}
  async request(
    method: string,
    data: JsonValue,
    signal: AbortSignal,
    onHung?: () => void,
  ): Promise<JsonValue> {
    signal.throwIfAborted();
    if (this.closed) throw this.closed;
    if (this.pending.size >= 128)
      throw new Error('Too many pending worker requests');
    bounded(data);
    const id = randomUUID();
    const promise = new Promise<JsonValue>((resolve, reject) =>
      this.pending.set(id, { resolve, reject }),
    );
    let grace: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      const p = this.pending.get(id);
      if (!p) return;
      this.send({ v: apiVersion, id, kind: 'cancel' });
      if (onHung)
        grace = setTimeout(() => {
          if (this.pending.delete(id)) {
            onHung();
            p.reject(signal.reason);
          }
        }, 125);
      else {
        this.pending.delete(id);
        p.reject(signal.reason);
      }
    };

    signal.addEventListener('abort', abort, { once: true });
    try {
      json(data);
      this.send({ v: apiVersion, id, kind: 'call', method, data });
      const result = await promise;
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(grace);
      this.pending.delete(id);
      signal.removeEventListener('abort', abort);
    }
  }
  async receive(raw: unknown): Promise<void> {
    if (this.closed) return;
    bounded(raw);
    const { v, id: rawId, kind, data, method } = object(raw, 'worker message');
    const id = string(rawId);
    if (v !== apiVersion) throw new Error('Worker API mismatch');
    if (kind === 'cancel') {
      this.incoming.get(id)?.abort();
      return;
    }
    json(data);
    if (kind === 'ok' || kind === 'error') {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (kind === 'error') p.reject(new Error(string(data)));
      else p.resolve(data);
      return;
    }
    if (kind !== 'call' || this.incoming.size >= 128 || this.incoming.has(id))
      throw new Error('Invalid worker message');
    const controller = new AbortController();
    this.incoming.set(id, controller);
    try {
      const result = await this.handle(string(method), data, controller.signal);
      json(result);
      bounded(result);
      if (!this.closed) this.send({ v, id, kind: 'ok', data: result });
    } catch (error) {
      if (!this.closed)
        this.send({
          v,
          id,
          kind: 'error',
          data:
            (error instanceof Error
              ? (error.stack ?? error.message)
              : String(error)
            ).slice(0, 4096) || 'Worker failed',
        });
    } finally {
      this.incoming.delete(id);
    }
  }
  close(error: Error): void {
    this.closed = error;
    for (const pending of this.pending.values()) pending.reject(error);
    for (const request of this.incoming.values()) request.abort(error);
    this.pending.clear();
    this.incoming.clear();
  }
}
