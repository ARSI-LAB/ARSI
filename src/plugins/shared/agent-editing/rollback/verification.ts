import {
  parseFileTree,
  type ChangeManifest,
  type EditChange,
  type RuntimeContext,
} from '../../../../contracts/index.js';
import { canonical } from '../../../../shared/json.js';
import { parseConfig } from '../../../../shared/schema.js';
import {
  filesByPath,
  changedFilePaths,
} from '../../../../shared/file-tree-diff.js';
import {
  inverse,
  shift,
  overlaps,
  replay,
  captureEdits,
  fileHash,
  patchSetSchema,
  type Tree,
  type Patch,
  type PatchSet,
} from './patches.js';

type Active = {
  change: EditChange;
  patches: Patch[];
  round: number;
  // Active again if this replacement is undone. Coordinates exclude the replacement.
  restores?: ActiveChanges;
};
export type ActiveChanges = Map<string, Active>;

function checkGroups(active: ActiveChanges, ids: Set<string>): void {
  for (const id of ids) {
    const entry = active.get(id);
    if (!entry) throw new Error('Unknown or inactive changeId ' + id);
    if (
      entry.change.atomic &&
      [...active.values()].some(
        ({ change: c }) =>
          c.groupId === entry.change.groupId && !ids.has(c.changeId),
      )
    )
      throw new Error(
        'Revert or replace the entire atomic group ' + entry.change.groupId,
      );
  }
}
// Move unrelated edits back into the coordinate system before a replacement.
// Only the incoming start is used by shift, and disjoint edits keep their length.
function beforeReplacement(item: Active, delta: Patch[]): Patch[] {
  return delta.map((d) => ({
    ...d,
    beforeStart: item.patches.reduce(
      (start, p) =>
        p.path === d.path && p.afterStart + p.after.length <= d.beforeStart
          ? start + p.before.length - p.after.length
          : start,
      d.beforeStart,
    ),
  }));
}
function advance(active: ActiveChanges, patches: Patch[]): ActiveChanges {
  const next: ActiveChanges = new Map();
  for (const [id, item] of active) {
    const moved: Active = {
      ...item,
      patches: item.patches.map((p) => shift(p, patches)),
    };
    if (item.restores)
      moved.restores = advance(item.restores, beforeReplacement(item, patches));
    next.set(id, moved);
  }
  return next;
}

export function applyChanges(
  active: ActiveChanges,
  changes: EditChange[],
  { undo, edits }: PatchSet,
  round: number,
): ActiveChanges {
  const remaining = new Map(active);
  const restored: ActiveChanges = new Map();
  for (const change of changes) {
    if (!change.revertsChangeId) continue;
    const item = active.get(change.revertsChangeId);
    if (!item)
      throw new Error('Inactive rollback target ' + change.revertsChangeId);
    remaining.delete(change.revertsChangeId);
    if (item.restores) {
      const others = undo.filter((p) => p.changeId !== change.changeId);
      for (const [id, prior] of advance(
        item.restores,
        beforeReplacement(item, others),
      ))
        restored.set(id, prior);
    }
  }
  const base = new Map([...advance(remaining, undo), ...restored]);
  const added: ActiveChanges = new Map();
  for (const change of changes) {
    if (change.action === 'revert') continue;
    const patches = edits.filter((p) => p.changeId === change.changeId);
    if (!patches.length) throw new Error('Missing patch ' + change.changeId);
    const entry: Active = { change, round, patches };
    const replaced: ActiveChanges = new Map();
    for (const id of change.supersedesChangeIds ?? []) {
      const old = base.get(id);
      if (!old) throw new Error('Inactive replacement target ' + id);
      for (const path of old.change.files)
        if (
          !patches.some(
            (edit) =>
              edit.path === path && old.patches.some((p) => overlaps(p, edit)),
          )
        )
          throw new Error(
            'Replacement must actually change the previous implementation: ' +
              id,
          );
      replaced.set(id, old);
      base.delete(id);
    }
    if (replaced.size)
      entry.restores = advance(
        replaced,
        edits.filter((p) => p.changeId !== change.changeId),
      );
    added.set(change.changeId, entry);
  }
  return new Map([...advance(base, edits), ...added]);
}

export async function activeChanges(
  ctx: RuntimeContext,
  past: {
    round: number;
    manifest: ChangeManifest;
    patchSetRef: string | null;
  }[],
): Promise<ActiveChanges> {
  let active: ActiveChanges = new Map();
  for (const r of past) {
    if (!r.patchSetRef)
      throw new Error('Missing rollback patches for H' + r.round);
    const patches = parseConfig<PatchSet>(
      patchSetSchema,
      await ctx.artifacts.readJson(r.patchSetRef),
      'reversible patches',
    );
    active = applyChanges(active, r.manifest.changes, patches, r.round);
  }
  return active;
}
export async function readTree(
  ctx: RuntimeContext,
  artifactRef: string,
): Promise<Tree> {
  return filesByPath(
    parseFileTree(await ctx.artifacts.readJson(artifactRef)).files,
  );
}
export function rollbackPlan(
  tree: Tree,
  active: ActiveChanges,
): {
  patches: Patch[];
  files: { path: string; hash: string | null; mode: number | null }[];
} {
  const patches = [...active.values()].flatMap((a) => a.patches);
  return {
    patches,
    files: [...new Set(patches.map((p) => p.path))].map((path) => ({
      path,
      hash: fileHash(tree.get(path)),
      mode: tree.get(path)?.mode ?? null,
    })),
  };
}

export function verifyPatches(
  base: Tree,
  child: Tree,
  manifest: ChangeManifest,
  active: ActiveChanges,
): PatchSet {
  const undoIds = new Map<string, string>(),
    replaced = new Set<string>();
  for (const c of manifest.changes) {
    if (c.action === 'revert') {
      const id = c.revertsChangeId!,
        old = active.get(id)?.change;
      if (
        !old ||
        undoIds.has(id) ||
        old.componentLayer !== c.componentLayer ||
        canonical(old.files) !== canonical(c.files) ||
        canonical(old.componentIds) !== canonical(c.componentIds) ||
        canonical(old.patternIds) !== canonical(c.patternIds)
      )
        throw new Error('Invalid or duplicate rollback: ' + id);
      undoIds.set(id, c.changeId);
    } else if (c.supersedesChangeIds) {
      if (c.action !== 'modify')
        throw new Error('Only modify can supersede a change');
      for (const id of c.supersedesChangeIds) {
        const old = active.get(id)?.change;
        if (
          replaced.has(id) ||
          !old ||
          !old.files.every((path) => c.files.includes(path))
        )
          throw new Error('Invalid replacement: ' + id);
        replaced.add(id);
      }
    }
  }
  checkGroups(active, new Set(undoIds.keys()));
  checkGroups(active, replaced);
  for (const id of undoIds.keys())
    if (replaced.has(id))
      throw new Error('Cannot both revert and replace ' + id);
  const undo = inverse(
    base,
    [...undoIds.keys()].flatMap((id) => active.get(id)!.patches),
    undoIds,
  );
  const intermediate = replay(base, undo);
  const edits = captureEdits(
    intermediate,
    child,
    manifest.changes.filter((c) => c.action !== 'revert'),
  );
  // A later edit may not mask an inverse or silently clobber another live change.
  for (const patch of undo) shift(patch, edits);
  // Reconstruct the live set now so an ambiguous edit cannot break the following round.
  applyChanges(active, manifest.changes, { undo, edits }, 0);
  const actual = new Set(changedFilePaths(base, child)),
    declared = new Set(manifest.changes.flatMap((c) => c.files));
  if (
    actual.size !== declared.size ||
    [...declared].some((p) => !actual.has(p))
  )
    throw new Error('Changed paths and manifest files must match exactly');
  return { undo, edits };
}
