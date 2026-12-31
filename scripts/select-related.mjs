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

import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const unit = /^tests\/unit\/[^/]+\.test\.(ts|mjs)$/;
const code =
  /^(?:src|web|tests\/(?:unit|fixtures|helpers)|scripts)\/.*\.(?:[cm]?[tj]sx?)$/;
function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 96 * 1024 * 1024,
  });
}
function tree(rev) {
  const files = new Map();
  for (const row of git('ls-tree', '-rz', rev).split('\0')) {
    if (!row) continue;
    const index = row.indexOf('\t');
    files.set(row.slice(index + 1), row.slice(0, index).split(' ')[2]);
  }
  return files;
}

function references(path, text) {
  const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
  if (ast.parseDiagnostics.length) throw new Error('Could not parse ' + path);
  const references = [];
  const inputs = new Set();
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) references.push(node.text);
  };
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      add(node.moduleSpecifier);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      add(node.argument.literal);
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === 'require') ||
        (ts.isPropertyAccessExpression(callee) &&
          callee.name.text === 'resolve' &&
          ts.isMetaProperty(callee.expression))
      )
        add(node.arguments[0]);
      if (
        path.startsWith('tests/') &&
        ts.isIdentifier(callee) &&
        ['join', 'resolve'].includes(callee.text) &&
        node.arguments.length &&
        node.arguments.every(ts.isStringLiteralLike)
      )
        inputs.add(node.arguments.map((x) => x.text).join('/'));
    }
    if (
      ts.isStringLiteralLike(node) &&
      /^\.{1,2}\/.*\.(?:[cm]?[jt]sx?)$/.test(node.text) &&
      !path.startsWith('tests/')
    )
      inputs.add(node.text);
    if (
      path.startsWith('tests/') &&
      ts.isStringLiteralLike(node) &&
      /^(?:\.{1,2}\/|(?:src|web|dist|examples|scripts|tests\/fixtures|skills|docs|\.github|\.atomgit)\/)/.test(
        node.text,
      )
    )
      inputs.add(node.text);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return { references, inputs: [...inputs] };
}

// Keep both sides of a removal or rename. The same blob can be a test and
// a source file, so parse it in the context of its path in each tree.
function parseBlobs(trees) {
  const todo = new Map();
  for (const files of trees) {
    for (const [name, id] of files) {
      if (code.test(name)) todo.set(id + ':' + name, { id, name });
    }
  }
  const requests = [...todo.values()].map((item) => item.id);
  const buffer = execFileSync('git', ['cat-file', '--batch'], {
    input: requests.join('\n') + '\n',
    maxBuffer: 96 * 1024 * 1024,
  });
  const parsed = new Map();
  let offset = 0;
  for (const [key, { id, name }] of todo) {
    const end = buffer.indexOf(10, offset);
    const [hash, type, n] = buffer.toString('ascii', offset, end).split(' ');
    const size = Number(n);
    if (hash !== id || type !== 'blob' || !Number.isSafeInteger(size))
      throw new Error('Missing Git blob for ' + name);
    offset = end + 1;
    parsed.set(
      key,
      references(name, buffer.toString('utf8', offset, offset + size)),
    );
    offset += size + 1;
  }
  return parsed;
}
function local(name, value, files) {
  let target = value.startsWith('.')
    ? posix.join(posix.dirname(name), value)
    : value;
  target = target.replace(/^dist\/src\//, 'src/').replace(/[?#].*$/, '');
  if (files.has(target)) return target;
  const stem = target.replace(/\.(mjs|js|cjs|jsx)$/, '');
  for (const ext of [
    '.ts',
    '.tsx',
    '.mjs',
    '.js',
    '.mts',
    '.cts',
    '/index.ts',
    '/index.tsx',
    '/index.js',
  ]) {
    if (files.has(stem + ext)) return stem + ext;
  }
}
function dependents(trees) {
  const parsed = parseBlobs(trees);
  const reverse = new Map();
  function add(target, source) {
    if (!reverse.has(target)) reverse.set(target, new Set());
    reverse.get(target).add(source);
  }
  for (const files of trees) {
    for (const [name, id] of files) {
      if (!code.test(name)) continue;
      const { references, inputs } = parsed.get(id + ':' + name);
      const imports = new Set(references);
      for (const specifier of references) {
        if (!specifier.startsWith('.')) continue;
        const target = local(name, specifier, files);
        if (target) add(target, name);
      }
      for (const specifier of inputs) {
        if (imports.has(specifier)) continue;
        const target = local(name, specifier, files);
        if (target && !unit.test(target)) add(target, name);
        else {
          const dir = specifier.startsWith('.')
            ? posix.join(posix.dirname(name), specifier)
            : specifier;
          if (
            /^(?:tests\/fixtures|examples|skills|src\/policies)\/.+/.test(dir)
          )
            add(dir.replace(/\/$/, '') + '/', name);
        }
      }
    }
  }
  // Policies are registered from a list of names rather than static imports.
  for (const files of trees)
    for (const name of files.keys()) {
      if (/^src\/policies\/.*\/(?:policy|dreaming)\.yaml$/.test(name))
        add(name, 'src/runtime/builtins.ts');
    }
  return reverse;
}
function impacted(changed, reverse) {
  const parent = new Map();
  const queue = [];
  function enqueue(name, via) {
    if (!parent.has(name)) {
      queue.push(name);
      parent.set(name, via);
    }
  }
  for (const name of changed) {
    enqueue(name, null);
    let dir = posix.dirname(name);
    while (dir !== '.' && dir !== '/') {
      if (reverse.has(dir + '/')) enqueue(dir + '/', name);
      dir = posix.dirname(dir);
    }
  }
  for (let i = 0; i < queue.length; i++)
    for (const name of reverse.get(queue[i]) ?? []) enqueue(name, queue[i]);
  return parent;
}
// Non-module dependencies include child CLIs, prompts and files read via computed paths.
const checks = [
  [
    /^(?:docs\/|(?:LICENSE|AGENTS\.md|Third_Party_Open_Source_Software_Notice\.md|README[^/]*\.md)$|examples\/.*README[^/]*\.md$)/,
    /^(?:check-docs|skill-recipes|entry)$/,
  ],
  [/^skills\/arsi\//, /^(?:check-docs|skill-recipes|entry|typescript-policy)$/],
  [/^web\/|^tests\/fixtures\/web-/, /^(?:web-|entry$|check-architecture$)/],
  [
    /^(?:\.github|\.atomgit)\//,
    /^(?:ci-workflow|review-|check-architecture|gitcode-ut$)/,
  ],
  [
    /^(?:scripts\/check-[^/]+\.mjs|eslint\.config\.mjs|package\.json)$/,
    /^(?:check-|entry$|ci-workflow$|contract-types$|private-source$)/,
  ],
  [
    /^(?:src\/policies\/greedy\/|examples\/harness\/[^/]*greedy\/)/,
    /^(?:greedy-recipe|dsh-joint-example|agent-task-delivery|entry|doctor-evaluators|evaluator-recipes|private-source|policy|resource-operations|resource-scope|recipe-credentials|harness-runtime|harness-export)$/,
  ],
  [
    /^src\/policies\/wikiskill\/|^examples\/harness\/[^/]*wikiskill\//,
    /^(?:adaptive-wikiskill|wikiskill-policy|policy|entry)$/,
  ],
  [
    /^src\/plugins\/memory-agent\/.*\.md$/,
    /^(?:memory-|doctor-business$|agent-editing-context$|entry$)/,
  ],
  [
    /^src\/plugins\/reflection-agent\/.*\.md$/,
    /^(?:reflection-|manager-reflection-|doctor-business$|entry$|operator-metrics-reflection$)/,
  ],
  [
    /^src\/plugins\/watchdog-agent\/.*\.md$/,
    /^(?:watchdog|doctor-business$|entry$)/,
  ],
  [
    /^(?:src\/policies\/memory\/|src\/policies\/.*\/reflection\.yaml$)/,
    /^(?:memory-|reflection-|policy$)/,
  ],
  [
    /^(?:src\/policies\/gepa\/|examples\/harness\/[^/]*gepa\/)/,
    /^(?:gepa-|policy$|entry$)/,
  ],
  [
    /^(?:src\/policies\/harness2\/|examples\/harness\/[^/]*harness2\/|tests\/fixtures\/harness\/)/,
    /^(?:harness|adaptive-|entry$|policy$|evaluator-recipes$)/,
  ],
  [
    /^(?:src\/policies\/gym-rsi\/|examples\/harness\/[^/]*gym[^/]*\/)/,
    /^(?:gym-|policy$|entry$|evaluator-recipes$)/,
  ],
  [
    /^(?:examples\/artifacts\/inference\/|src\/policies\/parameter\/)/,
    /^(?:parameter-|inference-|entry$|evaluator-recipes$|recipe-binding$)/,
  ],
  [
    /^(?:src\/policies\/operator-search\/|examples\/artifacts\/kernel\/|tests\/fixtures\/operator-)/,
    /^(?:operator-|mmoe-|operatorbench$|proposer-operator|entry$|cli-commands$|application-kernel$)/,
  ],
  [/^tests\/(?:fixtures|helpers)\/watchdog/, /^watchdog/],
  [/^tests\/fixtures\/reflection\//, /^(?:reflection-|manager-reflection-)/],
  [
    /^tests\/fixtures\/[^/]+-cli\.cjs$/,
    /^(?:agent-|native-|doctor-|codex-|watchdog)/,
  ],
];
function owners(path, files) {
  const patterns = checks
    .filter(([match]) => match.test(path))
    .map(([, pattern]) => pattern);
  if (!patterns.length) return [];
  return files.filter((file) =>
    patterns.some((pattern) =>
      pattern.test(
        file.slice('tests/unit/'.length).replace(/\.test\.(?:ts|mjs)$/, ''),
      ),
    ),
  );
}
function select(base, head) {
  const before = tree(base),
    after = tree(head),
    trees = [before, after];
  const tests = [...after.keys()].filter((path) => unit.test(path)).sort();
  if (!tests.length) throw new Error('No unit tests found');
  const changed = git(
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    base,
    head,
    '--',
  )
    .split('\0')
    .filter(Boolean);
  const full = (reason) => ({
    base,
    head,
    changes: changed.length,
    mode: 'full',
    reason,
    files: tests,
  });
  if (!changed.length) return full('empty diff');
  if (tests.every((name) => changed.includes(name)))
    return full('all tests touched');
  for (const file of changed) {
    if (unit.test(file) && !after.has(file))
      return full('removed test ' + file);
    if (
      /^(?:pnpm-(?:lock|workspace)\.yaml|patches\/|tsconfig.*\.json|\.atomgit\/ut\/|scripts\/(?:build|run-related|select-related)\.mjs)/.test(
        file,
      )
    )
      return full(file);
    if (file === 'package.json') {
      // A packaging-only edit does not change dependency installation.
      const a = JSON.parse(git('show', base + ':package.json')),
        b = JSON.parse(git('show', head + ':package.json'));
      delete a.files;
      delete b.files;
      if (JSON.stringify(a) !== JSON.stringify(b)) return full(file);
    }
  }
  const reverse = dependents(trees);
  const live = impacted(changed, reverse);
  const selected = new Map();
  function chain(path) {
    const steps = [];
    while (path) {
      steps.push(path);
      path = live.get(path);
    }
    return steps;
  }
  for (const file of tests) if (live.has(file)) selected.set(file, chain(file));
  // Require a known consumer for every change, even if a different file in
  // the same PR already selected some tests.
  const covered = new Set(tests);
  const forward = new Map();
  for (const [item, parents] of reverse)
    for (const parent of parents) {
      if (!forward.has(parent)) forward.set(parent, []);
      forward.get(parent).push(item);
    }
  for (const file of covered)
    for (const input of forward.get(file) ?? []) covered.add(input);
  for (const path of changed) {
    if (unit.test(path)) continue;
    const candidates = owners(path, tests);
    for (const file of candidates)
      if (!selected.has(file))
        selected.set(file, [file, 'resource or tool', path]);
    if (!covered.has(path) && !candidates.length) {
      let dir = posix.dirname(path);
      while (dir !== '.' && !covered.has(dir + '/')) dir = posix.dirname(dir);
      if (dir === '.') return full('no known consumer for ' + path);
    }
  }
  if (!selected.size || selected.size === tests.length)
    return full(selected.size ? 'all tests affected' : 'empty selection');
  return {
    base,
    head,
    changes: changed.length,
    mode: 'incremental',
    files: [...selected.keys()].sort(),
    reasons: Object.fromEntries(selected),
  };
}

export function selectMerge() {
  const parents = git('rev-list', '--parents', '-n', '1', 'HEAD')
    .trim()
    .split(' ');
  if (parents.length !== 3)
    throw new Error(
      'Expected a merge commit with two parents (checkout depth >= 2)',
    );
  return select(parents[1], parents[0]);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(JSON.stringify(selectMerge()));
