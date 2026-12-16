// Copied verbatim into the editing project. Only Node built-ins are available here.
import { createHash, randomUUID } from 'node:crypto';
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  chmodSync,
  renameSync,
  unlinkSync,
  lstatSync,
  mkdirSync,
} from 'node:fs';
import { dirname, join, matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
let destination = 'delivery';
function checkPath(path) {
  let dir = root;
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || /[\\:\0]/.test(part))
      throw new Error('Invalid path ' + path);
    dir = join(dir, part);
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error('Symbolic link in ' + path);
  }
  return dir;
}
function snapshot(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Expected a regular file: ' + path);
  return { data: readFileSync(path), mode: stat.mode & 0o777 };
}
function write(path, value) {
  if (value === null) {
    if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, value.data, { flag: 'wx', mode: value.mode });
    chmodSync(tmp, value.mode);
    renameSync(tmp, path);
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
}
function publish(writes) {
  const done = [];
  try {
    for (const item of writes) {
      write(item.path, item.after);
      done.push(item);
    }
  } catch (error) {
    for (const item of done.reverse()) write(item.path, item.before);
    throw error;
  }
}

function targetEntry(target, path) {
  return target.entries.find((e) =>
    e.kind === 'file'
      ? e.path === path
      : path.startsWith(e.path + '/') &&
        (e.include ?? ['**/*']).some((p) =>
          matchesGlob(path.slice(e.path.length + 1), p),
        ),
  );
}

function authorize({ edit: target }, path, action, size) {
  const rule = targetEntry(target, path);
  const editConstraints = target.limits;
  if (
    !rule?.changes.includes(action) ||
    target.protected?.some((p) => matchesGlob(path, p)) ||
    (editConstraints.allowedPaths &&
      !editConstraints.allowedPaths.some((p) => matchesGlob(path, p)))
  )
    throw new Error('Unauthorized path ' + path);
  if (
    size !== undefined &&
    (size < (rule.minBytes ?? 0) || size > (rule.maxBytes ?? Infinity))
  )
    throw new Error('Invalid restored size for ' + path);
}

// Map prior inverses in this session to the coordinates of the original worktree.
function restoreFile(input, file, patches, done, requested) {
  const path = checkPath(destination + '/candidate/' + file.path),
    before = snapshot(path);
  let lines = before?.data.toString('utf8').match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const original = patches
    .filter((p) => p.path === file.path)
    .sort(
      (a, b) => a.afterStart - b.afterStart || a.beforeStart - b.beforeStart,
    );
  let offset = 0;
  const earlier = original
    .filter((p) => done.has(p.changeId))
    .map((p) => {
      const start = p.afterStart + offset;
      offset += p.before.length - p.after.length;
      return { p, start };
    });
  for (const { p, start } of earlier.reverse()) {
    if (
      lines.slice(start, start + p.before.length).join('') !== p.before.join('')
    )
      throw new Error('Edited rollback range ' + file.path);
    lines.splice(start, p.before.length, ...p.after);
  }
  const digest = before
    ? createHash('sha256').update(lines.join('')).digest('hex')
    : null;
  if (digest !== file.hash || (before?.mode ?? null) !== file.mode)
    throw new Error('Working file changed: ' + file.path);
  let mode = file.mode;
  for (const p of original.reverse()) {
    if (!done.has(p.changeId) && !requested.has(p.changeId)) continue;
    if (
      lines.slice(p.afterStart, p.afterStart + p.after.length).join('') !==
      p.after.join('')
    )
      throw new Error('Conflicting change ' + p.changeId);
    lines.splice(p.afterStart, p.after.length, ...p.before);
    mode = p.beforeMode;
  }
  const after =
    mode === null ? null : { data: Buffer.from(lines.join('')), mode };
  authorize(
    input,
    file.path,
    !before ? 'create' : !after ? 'delete' : 'modify',
    after?.data.length,
  );
  return { path, before, after };
}
function listTree(dir, prefix = '', files = new Map()) {
  for (const item of readdirSync(
    checkPath(dir + (prefix ? '/' + prefix.slice(0, -1) : '')),
    { withFileTypes: true },
  )) {
    const path = prefix + item.name;
    if (item.isDirectory()) listTree(dir, path + '/', files);
    else if (item.isFile())
      files.set(path, snapshot(checkPath(dir + '/' + path)));
    else throw new Error('Only regular files in candidate trees');
  }
  return files;
}
function diff(current, versions, patch) {
  if (
    versions.length > 2 ||
    versions.some((v) => !/^\d+$/.test(v) || Number(v) > current)
  )
    throw new Error('Expected diff [FROM [TO]] with measured round numbers');
  const from = 'H' + Number(versions[0] ?? current);
  const to = versions.length === 2 ? 'H' + Number(versions[1]) : 'working';
  const original = listTree('context/history/' + from + '/candidate');
  const edited = listTree(
    to === 'working'
      ? destination + '/candidate'
      : 'context/history/' + to + '/candidate',
  );
  const files = [];
  for (const path of new Set([...original.keys(), ...edited.keys()])) {
    const before = original.get(path),
      after = edited.get(path);
    if (before?.mode === after?.mode && before.data.equals(after.data))
      continue;
    files.push({
      path,
      action: !before ? 'create' : !after ? 'delete' : 'modify',
      beforeBytes: before?.data.length ?? 0,
      afterBytes: after?.data.length ?? 0,
      ...(patch && {
        before: before?.data.toString() ?? null,
        after: after?.data.toString() ?? null,
      }),
    });
  }
  return { from, to, files };
}
async function check(input, manifest) {
  const { files } = diff(input.currentRound, [], false);
  if (!files.length || !manifest.changes.length)
    throw new Error('Make a real edit or rollback');
  const declared = new Set(manifest.changes.flatMap((c) => c.files));
  for (const file of files) {
    if (!declared.delete(file.path))
      throw new Error('Undeclared path ' + file.path);
    authorize(
      input,
      file.path,
      file.action,
      file.action === 'delete' ? undefined : file.afterBytes,
    );
  }
  if (declared.size)
    throw new Error('Unchanged paths: ' + [...declared].join(', '));
  const { maxChangedFiles, maxChangedBytes } = input.edit.limits;
  if (
    files.length > maxChangedFiles ||
    files.reduce((n, f) => n + f.afterBytes, 0) > maxChangedBytes
  )
    throw new Error('Edit exceeds target limits');
  const schema = read('tools/data/manifest-schema.json');
  for (const c of manifest.changes) {
    for (const key of schema.properties.changes.items.required)
      if (!Object.hasOwn(c, key))
        throw new Error('Missing change field ' + key);
    if (
      c.files.some(
        (path) =>
          (targetEntry(input.edit, path)?.component ?? 'file') !==
          (c.componentLayer ?? 'file'),
      )
    )
      throw new Error('Invalid layer or paths for ' + c.changeId);
  }
  if (
    manifest.patterns?.length ||
    manifest.responses?.some((r) => r.citations?.length)
  ) {
    const { checkCitations } = await import('./trace.mjs');
    checkCitations(manifest, input.currentRound);
  }
  return {
    status: 'preflight',
    files,
    scope:
      'paths, byte limits, required change fields, and citations. Host verification is authoritative.',
  };
}
function command() {
  const {
    positionals: [action, ...ids],
    values: v,
  } = parseArgs({
    allowPositionals: true,
    options: {
      slot: { type: 'string' },
      'dry-run': { type: 'boolean' },
      patch: { type: 'boolean' },
      reason: { type: 'string' },
      'expected-behavior': { type: 'string' },
      'expected-outcome': { type: 'string' },
    },
  });
  if (v.slot !== undefined) {
    if (!/^0[1-6]$/.test(v.slot)) throw new Error('Expected slot 01 to 06');
    destination = 'candidates/' + v.slot;
  }
  const manifestPath = destination + '/change-manifest.json';
  if (!action || action === 'help')
    return [
      'list',
      'show ID [--patch]',
      'patterns [ID]',
      'schema',
      'diff [FROM [TO]] [--patch]',
      'check',
      'revert ID... --dry-run',
      'revert ID... --reason TEXT --expected-behavior TEXT --expected-outcome TEXT',
    ];
  if (action === 'schema') return read('tools/data/manifest-schema.json');
  const input = read('context/input.json');
  if (action === 'diff') return diff(input.currentRound, ids, v.patch);
  const history = new Map();
  function historical(round) {
    if (!Number.isSafeInteger(round) || round < 1 || round > input.currentRound)
      throw new Error('Unknown historical round');
    const path = 'context/history/H' + round + '/manifest.json';
    if (!history.has(path)) history.set(path, read(path));
    return history.get(path);
  }
  if (action === 'patterns') {
    const patterns = new Map();
    for (let i = 1; i <= input.currentRound; i++)
      for (const { patternId, trigger, observedFailure } of historical(i)
        .patterns)
        if (!ids.length || ids.includes(patternId))
          patterns.set(patternId, { patternId, trigger, observedFailure });
    return [...patterns.values()];
  }
  const dest = checkPath(manifestPath);
  const before = snapshot(dest);
  const manifest = JSON.parse(before.data.toString('utf8'));
  if (action === 'check') return check(input, manifest);
  const entries = read('tools/data/change-index.json').map(
    ({ round, changeId }) => {
      const change = historical(round).changes.find(
        (c) => c.changeId === changeId,
      );
      if (!change) throw new Error('Missing historical change ' + changeId);
      return { change, round };
    },
  );
  const done = new Set(
    manifest.changes
      .filter((c) => c.action === 'revert')
      .map((c) => c.revertsChangeId),
  );
  const active = entries.filter((e) => !done.has(e.change.changeId));
  if (action === 'list')
    return active.map(({ change: c, round }) => ({
      changeId: c.changeId,
      rollback: c.atomic ? 'group' : 'individual',
      componentLayer: c.componentLayer,
      description: c.description,
      groupId: c.groupId,
      introducedRound: round,
    }));
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new Error('Provide distinct active change IDs');
  const requested = new Set(ids);
  const selected = ids
    .map((id) => {
      const entry = active.find((e) => e.change.changeId === id);
      if (!entry) throw new Error('Unknown or inactive changeId ' + id);
      return entry;
    })
    .sort((a, b) => b.round - a.round);
  const plan =
    action === 'show' && !v.patch ? null : read('tools/data/patches.json');
  if (action === 'show')
    return selected.map((e) => ({
      ...e,
      ...(v.patch && {
        patches: plan.patches.filter((p) => p.changeId === e.change.changeId),
      }),
    }));
  if (action !== 'revert') throw new Error('Expected list, show or revert');
  for (const { change: c } of selected) {
    if (
      c.atomic &&
      active.some(
        (e) =>
          e.change.groupId === c.groupId && !requested.has(e.change.changeId),
      )
    )
      throw new Error('Select entire atomic group ' + c.groupId);
    if (
      c.files.some(
        (path) =>
          (targetEntry(input.edit, path)?.component ?? 'file') !==
          c.componentLayer,
      )
    )
      throw new Error('Unsupported component ' + c.componentLayer);
  }
  const dry = v['dry-run'];
  if (
    !dry &&
    ![v.reason, v['expected-behavior'], v['expected-outcome']].every((x) =>
      x?.trim(),
    )
  )
    throw new Error(
      'Specify --reason, --expected-behavior and --expected-outcome',
    );
  const paths = [...new Set(selected.flatMap((e) => e.change.files))];
  const writes = paths.map((path) => {
    try {
      const file = plan.files.find((f) => f.path === path);
      if (!file) throw new Error('Missing patch file ' + path);
      return restoreFile(input, file, plan.patches, done, requested);
    } catch (error) {
      error.conflictingChangeIds = selected
        .filter((e) => e.change.files.includes(path))
        .map((e) => e.change.changeId);
      throw error;
    }
  });
  const result = {
    status: dry ? 'preview' : 'success',
    revertedChangeIds: ids,
    affectedFiles: paths,
    remainingActiveChanges: active
      .map((e) => e.change.changeId)
      .filter((id) => !requested.has(id)),
    newChangeIds: [],
  };
  if (dry) return result;
  for (const { change: c } of selected) {
    const changeId = 'r' + (input.currentRound + 1) + '-revert-' + c.changeId;
    if (
      manifest.changes.some((m) => m.changeId === changeId) ||
      manifest.responses.some((r) => r.targetChangeId === c.changeId)
    )
      throw new Error('Already addressed ' + c.changeId);
    manifest.changes.push({
      changeId,
      action: 'revert',
      revertsChangeId: c.changeId,
      componentLayer: c.componentLayer,
      componentIds: c.componentIds,
      files: c.files,
      description: 'Undo ' + c.changeId,
      patternIds: c.patternIds,
      rationale: v.reason,
      whyThisComponent:
        'Remove the ' +
        c.componentLayer +
        ' change' +
        ' while preserving unrelated edits.',
      targetTasks: c.riskTasks.length ? c.riskTasks : c.targetTasks,
      riskTasks: c.targetTasks,
      expectedBehavior: v['expected-behavior'],
      expectedOutcome: v['expected-outcome'],
    });
    manifest.responses.push({
      targetChangeId: c.changeId,
      disposition: 'revert',
      reason: v.reason,
      resultingChangeIds: [changeId],
    });
    result.newChangeIds.push(changeId);
  }
  writes.push({
    path: dest,
    before,
    after: {
      data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n'),
      mode: before.mode,
    },
  });
  publish(writes);
  return result;
}
try {
  console.log(JSON.stringify(await command(), null, 2));
} catch (error) {
  console.error(
    JSON.stringify({
      status: 'conflict',
      reason: error.message,
      conflictingChangeIds: error.conflictingChangeIds,
    }),
  );
  process.exitCode = 1;
}
