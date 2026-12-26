// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from './process.mjs';

const cleanGit = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};
const shaPattern = /^[a-f0-9]{40}$/;
export function commitId(id) {
  if (!shaPattern.test(id)) throw new Error('Expected a full commit SHA');
  return id;
}

export function changedLines(patch) {
  const ranges = { LEFT: [], RIGHT: [] };
  let oldLine;
  for (const line of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      // GitHub accepts additions and unchanged context on the RIGHT.
      const start = Number(hunk[2]);
      const count = Number(hunk[3] ?? 1);
      if (count) ranges.RIGHT.push([start, start + count - 1]);
    } else if (oldLine !== undefined) {
      if (line.startsWith('-')) {
        const last = ranges.LEFT.at(-1);
        if (last && last[1] + 1 === oldLine) last[1] = oldLine;
        else ranges.LEFT.push([oldLine, oldLine]);
        oldLine++;
      } else if (line.startsWith(' ')) {
        oldLine++;
      } else if (!line.startsWith('+') && !line.startsWith('\\')) {
        oldLine = undefined;
      }
    }
  }
  return ranges;
}

async function diff(runGit, from, to, includePatch) {
  const options = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--find-renames',
    from,
    to,
  ];
  const entries = (await runGit([...options, '--name-status', '-z'])).split(
    '\0',
  );
  const files = [];
  const patch = includePatch
    ? await runGit([...options, '--unified=3', '--'])
    : '';
  const anchors = new Map();
  for (let index = 0; index < entries.length - 1; ) {
    const status = entries[index++];
    const first = entries[index++];
    const paths = status.startsWith('R') ? [first, entries[index++]] : [first];
    const path = paths.at(-1);
    const changed = await runGit([...options, '--unified=3', '--', ...paths]);
    files.push(...paths);
    anchors.set(path, changedLines(changed));
  }
  return { files, patch, anchors };
}

async function stripProjectConfig(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (
      ['.codex', '.agents'].includes(entry.name.toLowerCase()) ||
      entry.isSymbolicLink()
    ) {
      await rm(path, { recursive: true, force: true });
    } else if (entry.isDirectory()) await stripProjectConfig(path);
  }
}

export async function withSnapshot(config, use) {
  const { root, trusted, remote, pr, previous, signal } = config;
  const temp = await mkdtemp(join(tmpdir(), 'arsi-review-'));
  try {
    const repo = join(temp, 'objects.git');
    const worktree = join(temp, 'checkout');
    const env = cleanGit;
    const runGit = (args) => git(repo, args, { env, signal });
    await git(temp, ['init', '--bare', '--template=', repo], { env, signal });
    // Share objects via fetch, never write PR refs or change the active index/worktree.
    await runGit([
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      root,
      commitId(trusted),
    ]);
    let head, base;
    if (pr) {
      await runGit([
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        remote,
        'refs/pull/' + pr.number + '/head',
      ]);
      head = (await runGit(['rev-parse', 'FETCH_HEAD'])).trim();
      if (head !== commitId(pr.head.sha))
        throw new Error('PR head changed during prepare');
      base = commitId(pr.base.sha);
      await runGit(['fetch', '--no-tags', remote, base]);
    } else {
      // Include staged, unstaged and non-ignored new files without changing the real index.
      const localEnv = {
        ...process.env,
        GIT_INDEX_FILE: join(temp, 'local.index'),
      };
      await git(root, ['read-tree', 'HEAD'], { env: localEnv, signal });
      await git(root, ['add', '--all', '--', '.'], { env: localEnv, signal });
      const tree = (
        await git(root, ['write-tree'], { env: localEnv, signal })
      ).trim();
      const author = {
        ...localEnv,
        GIT_AUTHOR_NAME: 'Local review',
        GIT_COMMITTER_NAME: 'Local review',
        GIT_AUTHOR_EMAIL: 'local@invalid',
        GIT_COMMITTER_EMAIL: 'local@invalid',
      };
      head = (
        await git(
          root,
          [
            '-c',
            'commit.gpgSign=false',
            'commit-tree',
            tree,
            '-p',
            'HEAD',
            '-m',
            'Local review snapshot',
          ],
          { env: author, signal },
        )
      ).trim();
      await runGit(['fetch', '--no-tags', root, commitId(head)]);
      base = trusted;
    }
    const mergeBase = (await runGit(['merge-base', base, head])).trim();
    // Match replay's full PR numstat, including both paths of a text rename.
    // Displayed patches and inline anchors retain rename detection.
    const stat = await runGit([
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--numstat',
      '-z',
      mergeBase,
      head,
      '--',
    ]);
    let textLines = 0;
    for (const row of stat.split('\0')) {
      if (!row) continue;
      const [added, deleted] = row.split('\t', 2);
      if (added !== '-') textLines += Number(added) + Number(deleted);
    }
    let reviewBase = mergeBase;
    if (previous && previous !== mergeBase) {
      // The head fetch already includes its ancestors. Reuse a reviewed commit
      // only while it is also descended from the current PR merge base.
      const history = await runGit([
        'rev-list',
        '--ancestry-path',
        mergeBase + '..' + head,
      ]);
      if (history.split('\n').includes(commitId(previous)))
        reviewBase = previous;
    }
    const incremental = await diff(runGit, reviewBase, head, true);
    const full =
      reviewBase !== mergeBase
        ? await diff(runGit, mergeBase, head, false)
        : incremental;
    await runGit(['worktree', 'add', '--detach', worktree, head]);
    await stripProjectConfig(worktree);
    const trustedBlob = (path) => runGit(['show', trusted + ':' + path]);
    const skillRoot = '.github/review/skill';
    const promptPath = skillRoot + '/SKILL.md';
    const filesAtBase = new Set(
      (await runGit(['ls-tree', '-r', '--name-only', '-z', trusted])).split(
        '\0',
      ),
    );
    const routes = JSON.parse(
      await trustedBlob('.github/review/context-routes.json'),
    );
    const sourcePaths = new Set(['AGENTS.md']);
    for (const route of routes.filter((route) =>
      route.paths.some((prefix) =>
        full.files.some((file) =>
          prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix,
        ),
      ),
    )) {
      for (const path of route.documents)
        if (filesAtBase.has(path)) sourcePaths.add(path);
      for (const topic of route.topics) {
        const path = skillRoot + '/references/' + topic + '.md';
        if (filesAtBase.has(path)) sourcePaths.add(path);
      }
    }
    const context = [];
    for (const path of sourcePaths)
      context.push({ path, content: await trustedBlob(path) });
    const emptyGhConfig = join(temp, 'empty-gh');
    await mkdir(emptyGhConfig);
    return await use({
      worktree,
      temp,
      emptyGhConfig,
      head,
      patch: incremental.patch,
      changedLines: textLines,
      findingLimit: Math.min(12, Math.max(3, Math.ceil(textLines / 250))),
      fullPaths: full.files,
      anchors: full.anchors,
      context,
      schema: JSON.parse(
        await trustedBlob('.github/review/finding.schema.json'),
      ),
      promptPath,
      prompt: await trustedBlob(promptPath),
    });
  } finally {
    await rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 250,
    });
  }
}
