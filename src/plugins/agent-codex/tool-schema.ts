import type { JsonObject, JsonValue } from '../../contracts/index.js';
import { object } from '../../shared/json.js';

/** Codex registers this schema for a dynamic tool. Runtime validates each call against the original. */
export function codexToolSchema(schema: JsonObject): {
  schema: JsonObject;
  wrapped: boolean;
} {
  const result = structuredClone(schema);
  const wrapped = Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf);
  const projectedUnions = new WeakMap<JsonObject, number>();
  const references: { shape: JsonObject; scope: JsonObject }[] = [];
  const visit = (value: JsonValue, resource: JsonObject): void => {
    if (typeof value === 'boolean') return;
    const shape = object(value);
    const scope =
      typeof shape.$id === 'string' && shape.$id && !shape.$id.startsWith('#')
        ? shape
        : resource;
    if (typeof shape.$ref === 'string') references.push({ shape, scope });
    delete shape.uniqueItems;
    if (shape.type === undefined) {
      const values = Object.hasOwn(shape, 'const') ? [shape.const] : shape.enum;
      if (Array.isArray(values) && values.length) {
        const types = [
          ...new Set(
            values.map((entry) =>
              entry === null
                ? 'null'
                : Array.isArray(entry)
                  ? 'array'
                  : typeof entry,
            ),
          ),
        ];
        shape.type = types.length === 1 ? types[0]! : types;
      }
    }
    if (Array.isArray(shape.oneOf)) {
      const existing = Array.isArray(shape.anyOf) ? shape.anyOf : [];
      projectedUnions.set(shape, existing.length);
      shape.anyOf = [...existing, ...shape.oneOf];
      delete shape.oneOf;
    }
    for (const key of [
      'properties',
      '$defs',
      'definitions',
      'patternProperties',
      'dependentSchemas',
      'dependencies',
    ]) {
      if (shape[key] !== undefined)
        for (const child of Object.values(object(shape[key]))) {
          // Draft 7 dependencies also admits arrays of required property names.
          if (!Array.isArray(child)) visit(child, scope);
        }
    }
    for (const key of [
      'items',
      'additionalProperties',
      'contains',
      'propertyNames',
      'additionalItems',
      'unevaluatedItems',
      'unevaluatedProperties',
      'not',
      'if',
      'then',
      'else',
    ]) {
      const child = shape[key];
      if (child !== undefined && !Array.isArray(child)) visit(child, scope);
    }
    for (const key of ['allOf', 'anyOf', 'items', 'prefixItems']) {
      const children = shape[key];
      if (Array.isArray(children))
        children.forEach((child) => visit(child, scope));
    }
  };
  visit(result, result);
  for (const { shape, scope } of references)
    shape.$ref = projectReference(
      String(shape.$ref),
      scope,
      wrapped && scope === result,
      projectedUnions,
    );
  if (!wrapped) return { schema: result, wrapped };
  const envelope: JsonObject = {
    type: 'object',
    properties: { result },
    required: ['result'],
    additionalProperties: false,
  };
  for (const key of ['$defs', 'definitions', '$id']) {
    if (result[key] !== undefined) {
      envelope[key] = result[key];
      delete result[key];
    }
  }
  return { schema: envelope, wrapped };
}

/** Keep a local pointer directed at the same subschema after moving the root and its unions. */
function projectReference(
  ref: string,
  scope: JsonObject,
  movedRoot: boolean,
  projectedUnions: WeakMap<JsonObject, number>,
): string {
  const hash = ref.indexOf('#');
  if (hash < 0 || (hash > 0 && ref.slice(0, hash) !== scope.$id)) return ref;
  const pointer = decodeURIComponent(ref.slice(hash + 1));
  if (pointer && !pointer.startsWith('/')) return ref; // named anchor
  const segments = pointer ? pointer.slice(1).split('/') : [];
  let target: JsonValue | undefined = scope;
  for (const [index, segment] of segments.entries()) {
    if (target === null || typeof target !== 'object') break;
    if (Array.isArray(target)) {
      target = target[Number(segment)];
    } else {
      const offset =
        segment === 'oneOf' ? projectedUnions.get(target) : undefined;
      const key = offset !== undefined ? 'anyOf' : segment;
      if (offset && segments[index + 1] !== undefined)
        segments[index + 1] = String(offset + Number(segments[index + 1]));
      segments[index] = key;
      target = target[key.replaceAll('~1', '/').replaceAll('~0', '~')];
    }
  }
  if (movedRoot && segments[0] !== '$defs' && segments[0] !== 'definitions')
    segments.unshift('properties', 'result');
  const relocated = segments.length ? '/' + segments.join('/') : '';
  return relocated === pointer
    ? ref
    : ref.slice(0, hash + 1) + encodeURI(relocated).replaceAll('#', '%23');
}
