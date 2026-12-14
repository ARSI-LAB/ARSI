import {
  OperationRejectedError,
  type JsonObject,
  type JsonSchema,
  type JsonValue,
} from '../../contracts/index.js';
import {
  reflectionParameterKeywords,
  type ReflectionParameterRules,
} from '../../contracts/runtime-evolution.js';
import { visitConfigValues } from '../../shared/config-fields.js';
import { errorText } from '../../shared/errors.js';
import { canonical, object } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { safeId } from '../storage/index.js';
import { assignPointer } from './resources.js';

export function parameterPath(binding: string): string {
  return 'parameters/' + safeId(binding) + '.json';
}

export function revisionParameterPaths(
  record: JsonObject,
  bindings?: ReadonlySet<string>,
): string[] {
  return Object.entries(object(record.targetRules ?? {}))
    .filter(
      ([binding, target]) =>
        (!bindings || bindings.has(binding)) &&
        object(target).parameters !== undefined,
    )
    .map(([binding]) => parameterPath(binding));
}

export interface SelectedParameters {
  configSchema: JsonSchema;
  fields: JsonObject;
  values: JsonObject;
}

function scalar(value: JsonValue): boolean {
  return value === null || typeof value !== 'object';
}

/** Expose only field constraints in the manifest. The full plugin schema still validates the draft. */
function parameterSchema(
  pointer: string,
  shape: JsonObject,
  rule: JsonObject,
): JsonObject {
  const field = Object.fromEntries(
    Object.entries(shape).filter(([key]) =>
      reflectionParameterKeywords.includes(key),
    ),
  );
  if (
    (typeof rule.minimum === 'number' &&
      typeof field.minimum === 'number' &&
      rule.minimum < field.minimum) ||
    (typeof rule.maximum === 'number' &&
      typeof field.maximum === 'number' &&
      rule.maximum > field.maximum)
  )
    throw new Error(
      'Reflection parameter bounds must be within the plugin Schema: ' +
        pointer,
    );
  // Keep both assertions when a constraint like a pattern or an enum is refined.
  if (
    Object.keys(rule).some(
      (key) =>
        key !== 'minimum' && key !== 'maximum' && Object.hasOwn(field, key),
    )
  )
    return { allOf: [field, rule] };
  return { ...field, ...rule };
}

export function selectParameters(
  schema: JsonSchema,
  config: JsonObject,
  rules: ReflectionParameterRules,
): SelectedParameters {
  const fields: JsonObject = {},
    values: JsonObject = {};
  visitConfigValues(schema, config, (pointer, value, shape) => {
    const rule = rules[pointer];
    if (!rule) return;
    if (
      shape['x-rsi-path'] !== undefined ||
      shape['x-rsi-binding'] !== undefined
    )
      throw new Error(
        'Resource paths and binding references cannot be Reflection parameters: ' +
          pointer,
      );
    if (shape['x-rsi-tunable'] !== true || !scalar(value)) return;
    const field = parameterSchema(pointer, shape, rule);
    validate(field, value, 'Current parameter ' + pointer);
    fields[pointer] = field;
    values[pointer] = value;
  });
  for (const pointer of Object.keys(rules))
    if (!Object.hasOwn(fields, pointer))
      throw new Error(
        'Expected a configured scalar x-rsi-tunable field: ' + pointer,
      );
  return { configSchema: schema, fields, values };
}

/** Apply edits to the caller's draft. A rejected draft must be discarded. */
export function applyParameterEdits(
  content: string,
  selected: SelectedParameters,
  config: JsonObject,
): boolean {
  try {
    const values = object(JSON.parse(content), 'parameter values');
    validate(
      {
        type: 'object',
        required: Object.keys(selected.fields),
        additionalProperties: false,
        properties: selected.fields,
      },
      values,
      'Reflection parameters',
    );
    if (canonical(values) === canonical(selected.values)) return false;
    for (const [pointer, value] of Object.entries(values)) {
      if (!scalar(value))
        throw new Error('Expected a scalar parameter: ' + pointer);
      assignPointer(config, pointer, value);
    }
    validate(selected.configSchema, config, 'Revised binding config');
    return true;
  } catch (cause) {
    throw new OperationRejectedError(
      'Invalid Reflection parameter edit: ' + errorText(cause),
      { cause },
    );
  }
}
