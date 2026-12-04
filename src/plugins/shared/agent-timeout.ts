import type { JsonValue, Operation } from '../../contracts/index.js';
import {
  agentExecutionDeadline,
  timedAgentCall,
} from '../../shared/agent-deadline.js';

/** Built-in backends retain their existing timeout configuration fields. */
export function withAgentExecutionTimeout<
  I extends JsonValue,
  O extends JsonValue,
>(operation: Operation<I, O>, timeoutMs: number | undefined): Operation<I, O> {
  if (timeoutMs === undefined) return operation;
  return {
    async execute(input, context) {
      if (
        timedAgentCall in context &&
        context[timedAgentCall] === context.callId
      )
        return operation.execute(input, context);
      using deadline = agentExecutionDeadline(context.signal, timeoutMs);
      const output = await operation.execute(
        input,
        context.extend({ signal: deadline.signal }),
      );
      deadline.signal.throwIfAborted();
      return output;
    },
    dispose: () => operation.dispose(),
  };
}
