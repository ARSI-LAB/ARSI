import {
  OperationRejectedError,
  type JsonObject,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { validateFields } from './field-validation.js';
import { parse, stringify } from 'smol-toml';
import { isDeepStrictEqual } from 'node:util';
import type {
  ChangedFile,
  FileTree,
} from '../shared/file-application/target.js';

const decode = (text: string) => Buffer.from(text, 'base64').toString('utf8');

// A registration disappears together with the final file of its resource.
// Removing a single nested file does not grant access to its settings.
function pairedRemovals(
  changes: ChangedFile[],
  removals: Record<string, string>,
  tree: FileTree,
  prefix: string,
) {
  const dropped = [];
  for (const [relative, table] of Object.entries(removals)) {
    const base = prefix + relative;
    const matches = (path: string) =>
      base.endsWith('/') ? path.startsWith(base) : path === base;
    if (
      changes.some((c) => c.change === 'delete' && matches(c.path)) &&
      !Object.keys(tree).some(matches)
    )
      dropped.push(table);
  }
  return dropped;
}

export function verifyFields(
  scope: JsonObject | undefined,
  changes: ChangedFile[],
  removals: Record<string, string> = {},
  tree: FileTree = {},
  project = false,
) {
  const prefix = project ? 'resources/' : '';
  const config = prefix + 'native/config.toml';
  const dropped = pairedRemovals(changes, removals, tree, prefix);
  if (dropped.length && !changes.some((c) => c.path === config))
    throw new OperationRejectedError('Remove the matching native registration');
  for (const change of changes) {
    const rules = scope?.[change.path];
    const linked = change.path === config && Object.keys(removals).length > 0;
    if (!rules && !linked) continue;
    try {
      if (!change.before) throw new Error('Expected existing settings');
      const fields = rules ? { ...object(rules) } : {};
      const before = decode(change.before);
      if (!linked || !dropped.length) {
        if (!change.after) throw new Error('Expected a modification');
        validateFields(change.path, fields, before, decode(change.after));
        continue;
      }
      const original = object(structuredClone(parse(before)));
      const result =
        change.after === null
          ? {}
          : object(structuredClone(parse(decode(change.after))));
      for (const table of dropped) {
        const [group, key] = table.split('/');
        const entries = object(original[group]);
        if (
          !Object.hasOwn(entries, key) ||
          Object.hasOwn(object(result[group] ?? {}), key)
        )
          throw new Error('Expected matching registration removal');
        delete entries[key];
        if (!Object.keys(entries).length) delete original[group];
        for (const pointer of Object.keys(fields))
          if (pointer.startsWith('/' + table + '/')) delete fields[pointer];
      }
      if (Object.keys(fields).length)
        validateFields(
          change.path,
          fields,
          stringify(original),
          stringify(result),
        );
      else if (!isDeepStrictEqual(original, result))
        throw new Error('Protected setting changed');
    } catch (error) {
      throw new OperationRejectedError(
        'Invalid or unauthorized settings in ' + change.path,
        { cause: error },
      );
    }
  }
}
