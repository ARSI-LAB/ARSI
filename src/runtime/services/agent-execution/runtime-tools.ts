import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../../contracts/index.js';

/** Scoped Runtime tools return data directly and never enter the business delivery journal. */
export const runtimeTools = Symbol('Runtime tools');
export interface RuntimeTools {
  readonly queries?: readonly JsonObject[];
  handles(name: string): boolean;
  execute(
    name: string,
    input: JsonObject,
    validate: (raw: unknown) => void,
    signal: AbortSignal,
  ): Promise<JsonValue>;
}
export function activeTools(
  ctx: RuntimeContext & { [runtimeTools]?: RuntimeTools },
): RuntimeTools | undefined {
  return ctx[runtimeTools];
}
