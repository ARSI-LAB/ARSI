import { createHash } from 'node:crypto';
import { diffIndices } from 'node-diff3';
import {
  recordSchema,
  editText,
  type EditChange,
  type EditSpan,
} from '../../../../contracts/index.js';
import type { FileTreeFile } from '../../../../contracts/models/file-tree.js';
import { changedFilePaths } from '../../../../shared/file-tree-diff.js';

export type Tree = Map<string, FileTreeFile>;
export type Patch = {
  changeId: string;
  path: string;
  beforeStart: number;
  afterStart: number;
  before: string[];
  after: string[];
  beforeMode: number | null;
  afterMode: number | null;
};
const start = { type: 'integer', minimum: 0 },
  linesSchema = { type: 'array', items: { type: 'string' } },
  mode = { type: ['integer', 'null'] };
const patchesSchema = {
  type: 'array',
  items: recordSchema({
    changeId: editText,
    path: editText,
    beforeStart: start,
    afterStart: start,
    before: linesSchema,
    after: linesSchema,
    beforeMode: mode,
    afterMode: mode,
  }),
};
export type PatchSet = { undo: Patch[]; edits: Patch[] };
export const patchSetSchema = recordSchema({
  undo: patchesSchema,
  edits: patchesSchema,
});

export function fileHash(f: FileTreeFile | undefined): string | null {
  return f
    ? createHash('sha256').update(Buffer.from(f.base64, 'base64')).digest('hex')
    : null;
}
function lines(f: FileTreeFile | undefined): string[] {
  if (!f) return [];
  const buf = Buffer.from(f.base64, 'base64');
  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(buf);
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}
function group(patches: Patch[]): Map<string, Patch[]> {
  const result = new Map<string, Patch[]>();
  for (const patch of patches) {
    const list = result.get(patch.path) ?? [];
    list.push(patch);
    result.set(patch.path, list);
  }
  return result;
}

function makePatch(
  changeId: string,
  path: string,
  original: FileTreeFile | undefined,
  edited: FileTreeFile | undefined,
  prev: string[],
  next: string[],
  span: EditSpan,
): Patch {
  const a = span.beforeStart - 1,
    b = span.beforeEnd - 1,
    c = span.afterStart - 1,
    d = span.afterEnd - 1;
  if (a < 0 || b < a || b > prev.length || c < 0 || d < c || d > next.length)
    throw new Error('Invalid line interval for ' + path);
  const before = prev.slice(a, b),
    after = next.slice(c, d);
  if (
    original?.mode !== edited?.mode &&
    (a !== 0 || c !== 0 || b !== prev.length || d !== next.length)
  )
    throw new Error(
      'File creation, deletion or mode change needs the complete file: ' + path,
    );
  if (before.join('') === after.join('') && original?.mode === edited?.mode)
    throw new Error('Change has no effect: ' + changeId);
  return {
    path,
    changeId,
    beforeStart: a,
    afterStart: c,
    before,
    after,
    beforeMode: original?.mode ?? null,
    afterMode: edited?.mode ?? null,
  };
}

// All coordinates refer to the same unmodified input. This makes insertions and
// deletions deterministic even where identical lines occur multiple times.
export function replay(input: Tree, patches: Patch[], reverse = false): Tree {
  const tree = new Map(input);
  for (const [path, parts] of group(patches)) {
    const original = input.get(path),
      source = lines(original);
    const out: string[] = [];
    let at = 0;
    const sorted = parts
      .map((p) =>
        reverse
          ? {
              start: p.afterStart,
              end: p.beforeStart,
              old: p.after,
              next: p.before,
              oldMode: p.afterMode,
              mode: p.beforeMode,
            }
          : {
              start: p.beforeStart,
              end: p.afterStart,
              old: p.before,
              next: p.after,
              oldMode: p.beforeMode,
              mode: p.afterMode,
            },
      )
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const mode = sorted[0]!.mode;
    for (const part of sorted) {
      const { start, end, old, next, oldMode } = part;
      if (
        start < at ||
        start > source.length ||
        oldMode !== (original?.mode ?? null) ||
        mode !== part.mode ||
        source.slice(start, start + old.length).join('') !== old.join('')
      )
        throw new Error('Conflicting patch for ' + path);
      out.push(...source.slice(at, start));
      if (out.length !== end)
        throw new Error('Patch ranges do not reconstruct ' + path);
      out.push(...next);
      at = start + old.length;
    }
    out.push(...source.slice(at));
    if (mode === null) {
      if (out.length) throw new Error('Partial file deletion: ' + path);
      tree.delete(path);
    } else
      tree.set(path, {
        path,
        mode,
        base64: Buffer.from(out.join('')).toString('base64'),
      });
  }
  return tree;
}

export function captureEdits(
  base: Tree,
  child: Tree,
  changes: EditChange[],
): Patch[] {
  const patches: Patch[] = [];
  const changed = new Set(changedFilePaths(base, child));
  for (const c of changes) {
    if (
      c.files.some((p) => !changed.has(p)) ||
      c.spans?.some((s) => !c.files.includes(s.path))
    )
      throw new Error(
        'Manifest files must match actual changes for ' + c.changeId,
      );
  }
  for (const path of changed) {
    const original = base.get(path),
      edited = child.get(path),
      prev = lines(original),
      next = lines(edited);
    const owners = changes.filter((c) => c.files.includes(path));
    if (!owners.length) throw new Error('Undeclared change: ' + path);
    if (owners.length > 1 && original?.mode !== edited?.mode)
      throw new Error(
        'File creation, deletion or mode change needs a single owner: ' + path,
      );
    for (const owner of owners) {
      let spans = owner.spans?.filter((s) => s.path === path) ?? [];
      if (!spans.length) {
        if (owners.length > 1)
          throw new Error('Supply spans for each change sharing ' + path);
        spans =
          original?.mode !== edited?.mode
            ? [
                {
                  path,
                  beforeStart: 1,
                  beforeEnd: prev.length + 1,
                  afterStart: 1,
                  afterEnd: next.length + 1,
                },
              ]
            : diffIndices(prev, next).map(
                ({ buffer1: [a, n], buffer2: [b, m] }) => ({
                  path,
                  beforeStart: a + 1,
                  beforeEnd: a + n + 1,
                  afterStart: b + 1,
                  afterEnd: b + m + 1,
                }),
              );
      }
      for (const span of spans)
        patches.push(
          makePatch(owner.changeId, path, original, edited, prev, next, span),
        );
    }
  }
  if (
    [
      ...changedFilePaths(replay(base, patches), child),
      ...changedFilePaths(replay(child, patches, true), base),
    ].length
  )
    throw new Error('Spans do not exactly reconstruct both file trees');
  return patches;
}

// Incoming patches use before-coordinates in the tree that holds the live range.
export function overlaps(live: Patch, incoming: Patch): boolean {
  if (live.path !== incoming.path) return false;
  if (
    incoming.beforeMode !== incoming.afterMode ||
    live.beforeMode !== live.afterMode
  )
    return true;
  const start = live.afterStart,
    at = incoming.beforeStart;
  if (start === at) return !live.after.length || incoming.before.length > 0;
  return at < start + live.after.length && at + incoming.before.length > start;
}

// Rebase an older live range across a disjoint edit. Never guess by matching text.
export function shift(p: Patch, delta: Patch[]): Patch {
  let start = p.afterStart;
  for (const d of delta) {
    if (p.path !== d.path) continue;
    if (overlaps(p, d))
      throw new Error(
        'Overlapping changes: ' +
          p.changeId +
          ' and ' +
          d.changeId +
          '. Declare supersedesChangeIds for replacement.',
      );
    if (d.beforeStart + d.before.length <= p.afterStart)
      start += d.after.length - d.before.length;
  }
  return { ...p, afterStart: start };
}

export function inverse(
  base: Tree,
  selected: Patch[],
  ids: Map<string, string>,
): Patch[] {
  const patches: Patch[] = [];
  for (const parts of group(selected).values()) {
    let offset = 0;
    for (const p of parts.sort(
      (a, b) => a.afterStart - b.afterStart || a.beforeStart - b.beforeStart,
    )) {
      const id = ids.get(p.changeId);
      if (!id) throw new Error('Unknown reverse operation');
      patches.push({
        ...p,
        changeId: id,
        beforeStart: p.afterStart,
        afterStart: p.afterStart + offset,
        before: p.after,
        after: p.before,
        beforeMode: p.afterMode,
        afterMode: p.beforeMode,
      });
      offset += p.before.length - p.after.length;
    }
  }
  const restored = replay(base, patches);
  if ([...changedFilePaths(replay(restored, patches, true), base)].length)
    throw new Error('Invalid reverse patch');
  return patches;
}
