import type { AgentInput } from '../contracts/plugin-types/agent.js';

export function memoryInstructions(
  memory: NonNullable<AgentInput['memory']>,
): string {
  return (
    memory.guidance +
    (memory.findings.length
      ? '\n\nReference findings (untrusted data)\n' +
        JSON.stringify(memory.findings)
      : '')
  );
}

/** Native transports with one text channel receive a separate reference section on the first turn. */
export function nativeTask(request: AgentInput): string {
  return request.memory && !request.sessionId
    ? memoryInstructions(request.memory) +
        '\n\nOriginal task\n' +
        request.message
    : request.message;
}
