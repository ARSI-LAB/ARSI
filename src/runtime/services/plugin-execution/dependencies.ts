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

import { isBuiltin } from 'node:module';
import { offlinePackages } from './offline-packages.js';
import { posix, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { digest, object } from '../../../shared/json.js';

export type SourceTree = {
  files: Record<string, string>;
  entry?: string;
  resources?: string[];
  npm?: Record<string, string>;
};
export type DependencyLock = {
  modules: string[];
  resources: string[];
  npm: Record<string, string>;
  integrity: string;
};
const root = fileURLToPath(
  new URL(
    import.meta.url.endsWith('.ts') ? '../../../../' : '../../../../../',
    import.meta.url,
  ),
);
const lockPath = join(
  root,
  import.meta.url.endsWith('.ts')
    ? 'pnpm-lock.yaml'
    : 'dist/plugin-sources/dependencies.yaml',
);
export function imports(
  path: string,
  body: string,
): { name: string; start: number; end: number }[] {
  const ast = ts.createSourceFile(path, body, ts.ScriptTarget.Latest, true);
  const result: { name: string; start: number; end: number }[] = [];
  function visit(node: ts.Node): void {
    let expr: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      expr = node.moduleSpecifier;
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      expr = node.argument.literal;
    if (ts.isExternalModuleReference(node))
      throw new Error('Unsupported import in ' + path);
    if (ts.isCallExpression(node)) {
      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require'
      )
        throw new Error('Unsupported require import in ' + path);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (!node.arguments[0]) throw new Error('Missing import in ' + path);
        expr = node.arguments[0];
      }
    }
    if (expr) {
      if (!ts.isStringLiteralLike(expr))
        throw new Error('Computed import in ' + path);
      result.push({
        name: expr.text,
        start: expr.getStart(ast),
        end: expr.end,
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return result;
}
export function localTarget(path: string, name: string): string {
  const target = posix.join(posix.dirname(path), name).replace(/\.js$/, '.ts');
  if (target.startsWith('../') || name.includes('\\') || name.includes(':'))
    throw new Error('Outside import ' + name);
  return target;
}
export function collectDependencies(
  input: SourceTree,
  changed: string[] = [],
): DependencyLock {
  const { files, entry = 'index.ts', resources = [], npm = {} } = input;
  const modules = new Set([
    entry,
    ...Object.keys(files).filter((p) => p.endsWith('.test.ts')),
    ...changed.filter((p) => p.endsWith('.ts')),
  ]);
  const packages: Record<string, string> = {};
  for (const path of resources)
    if (!Object.hasOwn(files, path) || path.endsWith('.ts'))
      throw new Error('Missing resource ' + path);
  for (const path of modules) {
    if (!Object.hasOwn(files, path))
      throw new Error('Unresolved or forbidden import ' + path);
    const body = files[path]!;
    const info = ts.preProcessFile(body, true, true);
    if (
      info.referencedFiles.length ||
      info.typeReferenceDirectives.length ||
      info.libReferenceDirectives?.length ||
      info.ambientExternalModules?.length
    )
      throw new Error('Unsupported external declarations in ' + path);
    for (const { name } of imports(path, body)) {
      if (
        name === 'arsi/contracts' ||
        (name.startsWith('node:') && isBuiltin(name))
      )
        continue;
      if (/^\.\.?\//.test(name)) {
        const target = localTarget(path, name);
        if (target.endsWith('.json') && resources.includes(target)) continue;
        if (!target.endsWith('.ts') || !Object.hasOwn(files, target))
          throw new Error(
            'Unresolved or forbidden import ' + name + ' in ' + path,
          );
        modules.add(target);
      } else {
        const pkg = name
          .split('/')
          .slice(0, name.startsWith('@') ? 2 : 1)
          .join('/');
        if (!Object.hasOwn(npm, pkg) || name.split('/').includes('..'))
          throw new Error(
            'Unresolved or forbidden import ' + name + ' in ' + path,
          );
        packages[pkg] = npm[pkg]!;
      }
    }
  }
  const integrity = Object.keys(packages).length
    ? offlinePackages(root, lockPath, packages).integrity
    : digest({});
  return {
    modules: [...modules].sort(),
    resources: [...resources].sort(),
    npm: packages,
    integrity,
  };
}
/** Project only approved, already installed packages into this disposable resolver. */
export async function prepareDependencies(
  directory: string,
  lock: unknown,
): Promise<void> {
  const { npm, integrity } = object(lock);
  const selected = object(npm);
  if (!Object.keys(selected).length) return;
  const copy = offlinePackages(root, lockPath, selected);
  if (copy.integrity !== integrity)
    throw new Error('Dependency integrity mismatch');
  await copy.materialize(directory);
}
