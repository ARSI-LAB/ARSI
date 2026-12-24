import type { JsonObject, JsonSchema, JsonValue } from './json.js';
import type { PluginContract } from './contract.js';
import type { RuntimeContext } from './runtime/context.js';

/** A concrete plugin uses the input and output types owned by its public contract. */
export interface Operation<
  I extends JsonValue = JsonValue,
  O extends JsonValue = JsonValue,
> {
  execute(input: I, context: RuntimeContext): Promise<O>;
  dispose(): Promise<void>;
}
/** C describes supplied configuration; fields with Schema defaults may be optional. */
export interface OperationDefinition<
  I extends JsonValue = JsonValue,
  O extends JsonValue = JsonValue,
  C extends JsonObject = JsonObject,
> {
  id: string;
  description?: string;
  implementationDigest?: string;
  capabilities?: import('./plugin-evolution.js').PluginCapabilities;
  concurrency?: { maxInFlight: number };
  contract: PluginContract;
  configSchema: JsonSchema;
  /** Trusted evaluator adapters can identify local scoring inputs inside opaque SDK configuration. */
  evaluationResources?(config: JsonObject): readonly {
    pointer: string;
    reference: string;
    kind: 'file' | 'directory';
  }[];
  create(config: C, context: RuntimeContext<C>): Promise<Operation<I, O>>;
}
