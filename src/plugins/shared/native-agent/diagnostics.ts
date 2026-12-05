import type {
  AgentObservation,
  AgentProcessLauncher,
  RuntimeContext,
} from '../../../contracts/index.js';
import type { AgentToolEndpoint } from './tool-server.js';
import { redactText } from '../../../shared/secrets.js';

export function nativeDiagnostics(
  context: RuntimeContext,
  diagnosticValues: readonly string[],
  endpoint?: AgentToolEndpoint,
): {
  launch: AgentProcessLauncher;
  record: (observation: AgentObservation) => void;
  redact: (message: string) => string;
} {
  // Some adapters serialize native errors into diagnostic strings.
  const authorization = endpoint?.headers.Authorization;
  const secrets = authorization
    ? [
        ...diagnosticValues,
        authorization,
        authorization.slice('Bearer '.length),
      ]
    : diagnosticValues;
  const values = [
    ...new Set(
      secrets.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]),
    ),
  ].sort((a, b) => b.length - a.length);
  const redact = (message: string): string => redactText(message, values);
  return {
    launch: (spec, onLine) =>
      context.runAgentProcess(
        values.length ? { ...spec, diagnosticValues: values } : spec,
        onLine,
      ),
    record(observation) {
      let { event } = observation;
      if (event.type === 'run.finished' && event.error !== undefined)
        event = { ...event, error: redact(event.error) };
      else if (event.type === 'observation.gap')
        event = { ...event, reason: redact(event.reason) };
      context.event.emit('rsi/agent-observation', { ...observation, event });
    },
    redact,
  };
}
