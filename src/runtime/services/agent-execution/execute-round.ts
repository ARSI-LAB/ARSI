import { inspectCandidate, applyDraftEdits } from './edit-snapshot.js';
import { addAbortListener } from 'node:events';
import type {
  AgentInput,
  AgentToolCall,
  JsonObject,
  JsonValue,
  Operation,
  RuntimeContext,
} from '../../../contracts/index.js';
import { object } from '../../../shared/json.js';

/** Only accept tools submitted by this execution, in submission order. */
export async function executeAgentRound(
  operation: Pick<Operation, 'execute'>,
  request: AgentInput,
  context: RuntimeContext,
  tools: ReadonlyMap<string, (input: unknown) => void>,
  accepted: AgentToolCall[],
): Promise<JsonObject> {
  const { signal, agentDelivery } = context;
  let accepting = true;
  let pending = Promise.resolve();
  const callAgentTool = (
    name: string,
    input: JsonObject,
  ): Promise<JsonValue> => {
    if (!accepting) return Promise.reject(new Error('Agent round has settled'));
    const previous = pending;
    const delivery = (async () => {
      const data = object(structuredClone(input), 'Agent tool input');
      await previous;
      signal.throwIfAborted();
      const validate = tools.get(name);
      if (!validate) throw new Error(`Unknown Agent tool ${name}`);
      validate(data);
      const development = agentDelivery?.development;
      if (development?.tools.some((t) => t.name === name)) {
        if (request.capture?.length !== 1 || request.capture[0] !== 'candidate')
          throw new Error('Plugin development requires a single candidate');
        const tree = await inspectCandidate(request.cwd);
        const { result, edits } = await development.run(
          name,
          data,
          tree,
          signal,
        );
        signal.throwIfAborted();
        if (edits?.length)
          await applyDraftEdits(request.cwd, tree, edits, signal);
        return result;
      }
      if (agentDelivery?.inspectFiles) {
        if (request.capture?.length !== 1 || request.capture[0] !== 'candidate')
          throw new Error('Draft inspection requires the candidate workspace');
        const tree = await inspectCandidate(request.cwd);
        signal.throwIfAborted();
        const result = await agentDelivery.inspectFiles(name, tree, signal);
        signal.throwIfAborted();
        return result;
      }
      const validation = agentDelivery?.validateTool?.(
        name,
        structuredClone(data),
        structuredClone(accepted),
        signal,
      );
      let subscription: Disposable | undefined;
      try {
        const outcome = await Promise.race([
          validation,
          new Promise<never>((_, reject) => {
            subscription = addAbortListener(signal, () =>
              reject(signal.reason),
            );
          }),
        ]);
        signal.throwIfAborted();
        if (outcome !== 'already-accepted')
          accepted.push({ name, input: data });
        return { accepted: true };
      } finally {
        subscription?.[Symbol.dispose]();
      }
    })();
    pending = delivery.then(
      () => undefined,
      () => undefined,
    );
    return delivery;
  };
  try {
    return object(
      await operation.execute(
        structuredClone(request),
        context.extend({ callAgentTool }),
      ),
      'Agent reply',
    );
  } finally {
    accepting = false;
    await pending;
  }
}
