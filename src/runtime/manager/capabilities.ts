import type {
  JsonValue,
  PluginGrant,
  RuntimeContext,
  PluginCapabilities,
  EvaluationProtocol,
} from '../../contracts/index.js';
import { object, string, strings } from '../../shared/json.js';

export function permits(
  grant: PluginGrant,
  requested: PluginCapabilities,
  method: string,
): void {
  if (
    !requested.services.some((s) => s === method && grant.services.includes(s))
  )
    throw new Error('Denied plugin capability ' + method);
}
export function containsRef(input: JsonValue, ref: string): boolean {
  if (input === ref) return true;
  return (
    !!input &&
    typeof input === 'object' &&
    Object.values(input).some((item) => containsRef(item, ref))
  );
}
export async function assertTraining(
  ctx: RuntimeContext,
  ref: string,
  protocol: EvaluationProtocol | undefined,
): Promise<void> {
  if (!ref.startsWith('measurement-'))
    throw new Error('Evidence requires a measurement reference');
  const measurement = await ctx.readMeasurement(ref);
  const call = await ctx.facts.read('calls', string(measurement.callId));
  if (
    call.experimentId !== ctx.experimentId ||
    call.status !== 'succeeded' ||
    call.bindingId === '_official' ||
    object(call.output).measurementRef !== ref
  )
    throw new Error('Evidence source denied');
  if (protocol) {
    const ids = strings(object(call.input).taskIds);
    if (!ids.length || !ids.every((id) => protocol.splits.train.includes(id)))
      throw new Error('Denied evidence from a protected split');
  }
}
export function workerServices(
  ctx: RuntimeContext,
  input: JsonValue,
  grant: PluginGrant,
  requested: PluginCapabilities,
  protocol?: EvaluationProtocol,
) {
  return async (method: string, args: JsonValue[]): Promise<JsonValue> => {
    ctx.signal.throwIfAborted();
    permits(grant, requested, method);
    if (method === 'readEvidence') {
      const refs = strings(args[0]);
      if (
        !grant.evidence ||
        !refs.length ||
        !refs.every((ref) => containsRef(input, ref))
      )
        throw new Error('Denied evidence outside call inputs');
      for (const ref of refs) await assertTraining(ctx, ref, protocol);
      const options = object(args[1] ?? {});
      if (options.format !== undefined)
        throw new Error('Denied evidence file view');
      if (options.view !== undefined && options.view !== grant.evidence)
        throw new Error('Denied evidence view');
      return ctx.readEvidence(refs, {
        view: grant.evidence,
        ...(typeof options.maxBytes === 'number'
          ? { maxBytes: Math.min(60000, options.maxBytes) }
          : {}),
      });
    }
    throw new Error('Unsupported Worker capability ' + method);
  };
}
