import { RuntimeContext } from '../../../contracts/runtime/context.js';
import type { Peer } from './ipc.js';

export function workerContext(
  peer: Peer,
  bindingId: string,
  experimentId: string,
  callId: string,
  signal: AbortSignal,
): RuntimeContext {
  return new RuntimeContext().extend({
    bindingId,
    experimentId,
    callId,
    idempotencyKey: callId,
    signal,
    cleanup: signal,
    directory: process.cwd(),
    readEvidence: (
      refs: string[],
      options?: Parameters<RuntimeContext['readEvidence']>[1],
    ) =>
      peer.request(
        'readEvidence',
        { callId, args: options ? [refs, options] : [refs] },
        signal,
      ),
  });
}
