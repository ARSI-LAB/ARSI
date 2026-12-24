import { RuntimeContext } from '../../../contracts/runtime/context.js';
import type {
  JsonObject,
  JsonValue,
  Candidate,
  AgentOutput,
} from '../../../contracts/index.js';
import { object, string, json } from '../../../shared/json.js';
import type { Peer } from './ipc.js';
import { Callbacks } from './leases.js';
export const callbacks = new Callbacks();
export function workerContext(
  peer: Peer,
  bindingId: string,
  experimentId: string,
  callId: string,
  signal: AbortSignal,
  session: string,
): RuntimeContext {
  const request = (method: string, args: JsonValue[]) =>
    peer.request(method, { callId, session, args }, signal);
  return new RuntimeContext().extend({
    bindingId,
    experimentId,
    callId,
    idempotencyKey: callId,
    signal,
    cleanup: signal,
    directory: process.cwd(),
    artifacts: {
      putJson: async (value) => {
        json(value);
        return string(await request('putArtifact', [value]));
      },
      readJson: (ref) => request('readArtifact', [ref]),
      async capture() {
        throw new Error('Unsupported Worker API artifacts.capture');
      },
      async materialize() {
        throw new Error('Unsupported Worker API artifacts.materialize');
      },
    },
    callAgentTool: (name, input) => request('agentTool', [name, input]),
    readEvidence: (refs, options) =>
      request('readEvidence', options ? [refs, options] : [refs]),
    readCandidate: async (ref) => {
      const data = object(await request('readCandidate', [ref]));
      const result: Candidate = {
        ref: string(data.ref),
        parentRef: data.parentRef === null ? null : string(data.parentRef),
        artifactRef: string(data.artifactRef),
        experimentId: string(data.experimentId),
      };
      return result;
    },
    readMeasurement: async (ref) =>
      object(await request('readMeasurement', [ref])),
    recordMeasurement: async (measurement) =>
      string(await request('recordMeasurement', [measurement])),
    applicationMetadata: async () =>
      object(await request('applicationMetadata', [])),
    application: async (input) =>
      object(await request('proposeCandidate', [input])),
    invoke: (binding, input) => request('invoke', [binding, input]),
    invokeAgent: async (binding, input, options) => {
      if (options)
        throw new Error('Unsupported invokeAgent delivery callbacks');
      return object(
        await request('invokeAgent', [binding, input]),
      ) as AgentOutput;
    },
    withInstance<T>(
      candidateRef: string,
      capability: string,
      use: (execution: JsonObject) => Promise<T>,
    ) {
      return callbacks.withInstance(
        session,
        (token) => request('withInstance', [candidateRef, capability, token]),
        use,
      );
    },
  });
}
