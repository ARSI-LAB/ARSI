import { isBuiltin } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { symlink, mkdir } from 'node:fs/promises';
import { posix, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { digest, object, string } from '../../../shared/json.js';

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
const packageDirectory = (name: string) => join(root, 'node_modules', name);
function checkModule(name: string, version: string): void {
  if (
    !/^(@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
    !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version)
  )
    throw new Error('Invalid dependency ' + name);
  const path = join(packageDirectory(name), 'package.json');
  if (
    !existsSync(path) ||
    object(JSON.parse(readFileSync(path, 'utf8'))).version !== version
  )
    throw new Error('Unavailable offline dependency ' + name + '@' + version);
}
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
        checkModule(pkg, npm[pkg]!);
        packages[pkg] = npm[pkg]!;
      }
    }
  }
  const integrity = Object.keys(packages).length
    ? digest(readFileSync(lockPath, 'utf8'))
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
  const packages = Object.entries(object(npm));
  if (!packages.length) return;
  if (digest(readFileSync(lockPath, 'utf8')) !== integrity)
    throw new Error('Dependency integrity mismatch');
  const store = join(
    directory,
    '.pnpm',
    digest({ platform: process.platform, arch: process.arch, npm, integrity }),
  );
  for (const [name, value] of packages) {
    checkModule(name, string(value));
    const link = join(directory, 'node_modules', name);
    const staged = join(store, name);
    await mkdir(dirname(staged), { recursive: true });
    await mkdir(dirname(link), { recursive: true });
    await symlink(packageDirectory(name), staged, 'junction');
    await symlink(staged, link, 'junction');
  }
}
