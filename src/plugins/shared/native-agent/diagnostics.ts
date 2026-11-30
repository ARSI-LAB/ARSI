import type {
  AgentObservation,
  AgentProcessLauncher,
  RuntimeContext,
} from '../../../contracts/index.js';
import { redactText } from '../../../shared/secrets.js';

export function nativeDiagnostics(
  context: RuntimeContext,
  diagnosticValues: readonly string[],
): {
  launch: AgentProcessLauncher;
  record: (observation: AgentObservation) => void;
  redact: (message: string) => string;
} {
  // Some adapters serialize native errors into diagnostic strings.
  const values = [
    ...new Set(
      diagnosticValues.flatMap((value) => [
        value,
        JSON.stringify(value).slice(1, -1),
      ]),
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
