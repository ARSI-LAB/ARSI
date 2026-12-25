import type { JsonSchema, JsonValue } from '../contracts/index.js';
import { visitConfigValues } from './config-fields.js';

export interface ConfigPathField {
  pointer: string;
  kind: 'file' | 'directory';
  reference: string;
  localOnly: boolean;
}

/** Enumerate declared paths against actual values, including present array items. */
export function configPathFields(
  schema: JsonSchema,
  value: JsonValue,
  pending?: ReadonlySet<string>,
): ConfigPathField[] {
  const fields = new Map<string, ConfigPathField>();
  visitConfigValues(
    schema,
    value,
    (pointer, reference, shape) => {
      if (typeof reference !== 'string') return;
      const declaration = shape['x-rsi-path'];
      const localOnly =
        declaration === 'local-file' || declaration === 'local-directory';
      const kind = localOnly ? declaration.slice('local-'.length) : declaration;
      if (kind !== 'file' && kind !== 'directory') return;
      const previous = fields.get(pointer);
      if (previous && previous.kind !== kind && !pending?.has(pointer))
        throw new Error(`Conflicting path declarations at ${pointer}`);
      fields.set(pointer, {
        pointer,
        kind,
        reference,
        localOnly: localOnly || previous?.localOnly === true,
      });
    },
    { pending },
  );
  return [...fields.values()];
}

/** Distinguish external resource URLs from local filesystem paths. */
export function isResourceUrl(value: string): boolean {
  return (
    !/^[A-Za-z]:[\\/]/.test(value) && /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)
  );
}

/** Persisted digests need the same path order in every locale. */
export function compareFilePaths(
  a: { path: string },
  b: { path: string },
): number {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}
