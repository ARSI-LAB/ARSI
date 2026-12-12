import {
  OperationRejectedError,
  type JsonObject,
  type JsonSchema,
} from '../../contracts/index.js';
import type { ReflectionParameterBounds } from '../../contracts/runtime-evolution.js';
import { visitConfigValues } from '../../shared/config-fields.js';
import { errorText } from '../../shared/errors.js';
import { canonical, object } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { safeId } from '../storage/index.js';
import { assignPointer, pointerValue } from './resources.js';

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
  fields: JsonObject;
  values: JsonObject;
}

/** The plugin declares the type, while the Reflection configuration may narrow its range. */
export function selectParameters(
  schema: JsonSchema,
  config: JsonObject,
  bounds: ReflectionParameterBounds,
): SelectedParameters {
  const declared = new Map<string, JsonObject>();
  visitConfigValues(schema, config, (pointer, _value, shape) => {
    if (shape['x-rsi-tunable'] === true) declared.set(pointer, shape);
  });
  const fields: JsonObject = {},
    values: JsonObject = {};
  for (const [pointer, { minimum, maximum }] of Object.entries(bounds)) {
    const shape = declared.get(pointer);
    if (!shape || (shape.type !== 'number' && shape.type !== 'integer'))
      throw new Error(
        'Expected a configured numeric x-rsi-tunable field: ' + pointer,
      );
    if (
      !Number.isFinite(minimum) ||
      !Number.isFinite(maximum) ||
      minimum > maximum ||
      (typeof shape.minimum === 'number' && minimum < shape.minimum) ||
      (typeof shape.maximum === 'number' && maximum > shape.maximum)
    )
      throw new Error(
        'Reflection parameter bounds must be ordered and within the plugin Schema: ' +
          pointer,
      );
    const field = { type: shape.type, minimum, maximum };
    const value = pointerValue(config, pointer);
    validate(field, value, 'Current parameter ' + pointer);
    fields[pointer] = field;
    values[pointer] = value;
  }
  return { fields, values };
}

export function editedParameterConfig(
  content: string,
  selected: SelectedParameters,
  schema: JsonSchema,
  config: JsonObject,
): JsonObject | undefined {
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
    if (canonical(values) === canonical(selected.values)) return;
    const updated = structuredClone(config);
    for (const [pointer, value] of Object.entries(values))
      assignPointer(updated, pointer, value);
    validate(schema, updated, 'Revised binding config');
    return updated;
  } catch (cause) {
    throw new OperationRejectedError(
      'Invalid Reflection parameter edit: ' + errorText(cause),
      { cause },
    );
  }
}
