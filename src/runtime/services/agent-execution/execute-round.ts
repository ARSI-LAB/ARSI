import { addAbortListener } from 'node:events';
import type {
  AgentInput,
  AgentToolCall,
  JsonObject,
  JsonValue,
  Operation,
  RuntimeContext,
} from '../../../contracts/index.js';
import { usesDeclaredTools } from '../../../shared/agent-delivery.js';
import { activeTools } from './runtime-tools.js';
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
      const raw = structuredClone(input);
      await previous;
      signal.throwIfAborted();
      const validate = tools.get(name);
      const internal = activeTools(context);
      const unknownTool = (): never => {
        throw new Error(`Unknown Agent tool ${name}`);
      };
      if (internal && (internal.handles(name) || usesDeclaredTools(context))) {
        return internal.execute(name, raw, validate ?? unknownTool, signal);
      }
      if (!validate) return unknownTool();
      const data = object(raw, 'Agent tool input');
      validate(data);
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
