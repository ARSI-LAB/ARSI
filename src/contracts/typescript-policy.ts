import type { JsonObject, JsonSchema, JsonValue } from './json.js';
import type { ProposerInput, ProposerOutput } from './plugin-types/proposer.js';
import type {
  MetricSelectorInput,
  MetricSelectorOutput,
} from './plugin-types/selector-metrics.js';
import type {
  InferencebenchInput,
  InferencebenchOutput,
} from './plugin-types/inferencebench.js';
import type {
  AgentbenchInput,
  AgentbenchOutput,
} from './plugin-types/agentbench.js';
import type {
  OperatorbenchInput,
  OperatorbenchOutput,
} from './plugin-types/operatorbench.js';
import type { AgentInput, AgentOutput } from './plugin-types/agent.js';
export type { JsonObject, JsonSchema, JsonValue };

type Contracts = {
  'contract.proposer': [ProposerInput, ProposerOutput];
  'contract.selector-metrics': [MetricSelectorInput, MetricSelectorOutput];
  'contract.inferencebench': [InferencebenchInput, InferencebenchOutput];
  'contract.operatorbench': [OperatorbenchInput, OperatorbenchOutput];
  'contract.agentbench': [AgentbenchInput, AgentbenchOutput];
  'contract.agent': [AgentInput, AgentOutput];
};
type Operation<C> = C extends keyof Contracts
  ? Contracts[C]
  : [JsonValue, JsonValue];
declare const marker: unique symbol;
interface Checkpoint {
  readonly [marker]: true;
}
type Requirements = Record<string, string>;
export interface PolicyContext<
  R extends Requirements,
  State extends JsonObject = JsonObject,
  Name extends string = string,
> {
  readonly input: Readonly<JsonObject>;
  readonly config: Readonly<JsonObject>;
  readonly application: { readonly initialCandidate: string };
  readonly signal: AbortSignal;
  readonly resume?: { readonly name: Name; readonly state: Readonly<State> };
  /** Calls settle independently. Join all outstanding calls before checkpoint or return. */
  invoke<K extends keyof R & string>(
    binding: K,
    input: Operation<R[K]>[0],
    options?: { id: string },
  ): Promise<Operation<R[K]>[1]>;
  /** Return this token immediately. The next invocation receives a JSON copy of state. */
  checkpoint(name: NoInfer<Name>, state: State): Checkpoint;
}
export interface PolicyDefinition<
  R extends Requirements,
  State extends JsonObject = JsonObject,
  Name extends string = string,
> {
  id: string;
  description?: string;
  require: R;
  inputSchema?: JsonObject;
  input?: JsonObject;
  configSchema?: JsonObject;
  stateSchema?: JsonObject;
  checkpoints?: Name[];
  outputSchema: JsonSchema;
  defaults?: JsonObject;
  run(ctx: PolicyContext<R, State, Name>): Promise<JsonValue | Checkpoint>;
}
/** Single-file Policy entrypoint. Metadata must be JSON literals for static loading. */
export function definePolicy<
  const R extends Requirements,
  State extends JsonObject = JsonObject,
  Name extends string = string,
>(
  definition: PolicyDefinition<R, State, Name>,
): PolicyDefinition<R, State, Name> {
  return definition;
}
