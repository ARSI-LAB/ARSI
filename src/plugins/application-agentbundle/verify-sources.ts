import { execFile } from 'node:child_process';
import { createRequire, isBuiltin, stripTypeScriptTypes } from 'node:module';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  matchesGlob,
  relative,
  resolve,
  sep,
} from 'node:path';
import { promisify } from 'node:util';
import { parse, type AnyNode } from 'acorn';
import { parseDocument } from 'yaml';
import { OperationRejectedError } from '../../contracts/index.js';
import {
  safePath,
  scanTree,
  targetEntry,
  type Target,
} from '../shared/file-application/target.js';
import type { BundleVerification } from './schema.js';

const run = promisify(execFile);
const sourceExtension = /\.(?:c|m)?js$/;

async function checkSyntax(
  command: string,
  args: string[],
  signal: AbortSignal,
): Promise<void> {
  await run(command, args, {
    signal,
    timeout: 10000,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
}

export async function verifyBundleSources(
  directory: string,
  manifest: { kind: string; plugins?: readonly string[] },
  config: BundleVerification,
  signal: AbortSignal,
  target?: Target,
): Promise<void> {
  if (config.contractFile) {
    const name = safePath(config.contractFile);
    const file = join(directory, name);
    try {
      if (
        basename(name) !== name ||
        !(await lstat(file)).isFile() ||
        !new TextDecoder('utf-8', { fatal: true })
          .decode(await readFile(file, { signal }))
          .trim()
      )
        throw new Error('expected a nonempty regular UTF-8 file');
    } catch (error) {
      signal.throwIfAborted();
      throw new OperationRejectedError(name + ': ' + String(error));
    }
  }
  if (!config.staticSourceCheck && !config.slotExports?.length) return;
  if (manifest.kind !== 'dsh-agent-bundle') {
    if (config.slotExports?.length)
      throw new OperationRejectedError(
        'Only DSH plugins declare JavaScript slot exports',
      );
    return verifyNativeSources(directory, manifest.kind, signal, target);
  }
  if (!manifest.plugins)
    throw new OperationRejectedError(
      'Source verification is not configured for ' + manifest.kind,
    );
  return verifyDshSources(directory, manifest.plugins, config, signal, target);
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}
function nodes(value: unknown): value is AnyNode {
  return (
    value !== null &&
    typeof value === 'object' &&
    'type' in value &&
    typeof value.type === 'string'
  );
}
function* descendants(node: AnyNode): Generator<AnyNode> {
  yield node;
  for (const child of Object.values(node)) {
    if (nodes(child)) yield* descendants(child);
    else if (Array.isArray(child))
      for (const part of child) if (nodes(part)) yield* descendants(part);
  }
}
async function* sources(directory: string): AsyncGenerator<string> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) yield* sources(file);
    else if (entry.isFile() && sourceExtension.test(file)) yield file;
  }
}

async function checkSource(
  file: string,
  root: string,
  base: string,
  pkg: Record<string, unknown>,
  required: readonly string[],
  syntax: boolean,
  signal: AbortSignal,
): Promise<void> {
  const label = relative(base, file);
  const fail = (message: string, line?: number): never => {
    throw new OperationRejectedError(
      label + (line ? ':' + line : '') + ': ' + message,
    );
  };
  if (syntax) {
    try {
      await checkSyntax(process.execPath, ['--check', file], signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && 'stderr' in error)
        fail(String(error.stderr).replaceAll(file, label));
      throw error;
    }
  }
  const source = await readFile(file, { encoding: 'utf8', signal });
  const module =
    extname(file) === '.mjs' ||
    (extname(file) !== '.cjs' && pkg.type === 'module');
  let ast;
  try {
    ast = parse(source, {
      ecmaVersion: 'latest',
      sourceType: module ? 'module' : 'commonjs',
      locations: true,
    });
  } catch (error) {
    throw new OperationRejectedError(label + ': ' + String(error));
  }
  const names = new Set<string>();
  for (const node of descendants(ast)) {
    if (node.type === 'ExportNamedDeclaration') {
      for (const spec of node.specifiers)
        names.add(
          spec.exported.type === 'Identifier'
            ? spec.exported.name
            : String(spec.exported.value),
        );
      const dec = node.declaration;
      if (dec?.type === 'VariableDeclaration')
        for (const v of dec.declarations)
          if (v.id.type === 'Identifier') names.add(v.id.name);
      if (
        (dec?.type === 'FunctionDeclaration' ||
          dec?.type === 'ClassDeclaration') &&
        dec.id
      )
        names.add(dec.id.name);
    }
    if (!syntax) continue;
    const common =
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'require';
    const from = common
      ? node.arguments[0]
      : node.type === 'ImportExpression'
        ? node.source
        : node.type === 'ImportDeclaration' ||
            node.type === 'ExportNamedDeclaration' ||
            node.type === 'ExportAllDeclaration'
          ? node.source
          : undefined;
    if (!from) continue;
    const line = node.loc?.start.line;
    if (from.type !== 'Literal' || typeof from.value !== 'string') {
      fail('Expected a literal module path', line);
      continue;
    }
    const spec = from.value;
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const target = resolve(dirname(file), spec);
      if (!within(root, target)) fail('Import leaves plugin: ' + spec, line);
      try {
        const resolved = await realpath(
          common ? createRequire(file).resolve(target) : target,
        );
        if (!within(root, resolved) || !(await lstat(resolved)).isFile())
          fail('Invalid local import: ' + spec, line);
      } catch (error) {
        if (error instanceof OperationRejectedError) throw error;
        fail('Missing local import: ' + spec, line);
      }
    } else {
      const dependency = spec
        .split('/')
        .slice(0, spec.startsWith('@') ? 2 : 1)
        .join('/');
      const declared = [pkg.dependencies, pkg.peerDependencies].some(
        (deps) =>
          deps && typeof deps === 'object' && Object.hasOwn(deps, dependency),
      );
      if (!(spec.startsWith('node:') && isBuiltin(spec)) && !declared)
        fail('Undeclared import: ' + spec, line);
    }
  }
  for (const name of required)
    if (!names.has(name)) fail('Missing slot export ' + name);
}

async function verifyDshSources(
  directory: string,
  plugins: readonly string[],
  config: BundleVerification,
  signal: AbortSignal,
  target?: Target,
): Promise<void> {
  const roots = plugins.map((path) => resolve(directory, path));
  const slots = new Map<string, string[]>();
  for (const slot of config.slotExports ?? []) {
    const path = resolve(directory, safePath(slot.directory));
    if (!roots.some((root) => within(root, path)))
      throw new OperationRejectedError(
        'Slot outside declared plugins: ' + slot.directory,
      );
    slots.set(path, slot.requiredExports);
  }
  for (const root of roots) {
    if (!within(directory, root))
      throw new OperationRejectedError('Invalid plugin directory');
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    for await (const file of sources(root)) {
      signal.throwIfAborted();
      const required = target?.protected.some((pattern) =>
        matchesGlob(relative(directory, file), pattern),
      )
        ? []
        : (slots.get(dirname(file)) ?? []);
      if (config.staticSourceCheck || required.length)
        await checkSource(
          file,
          root,
          directory,
          pkg,
          required,
          config.staticSourceCheck === true,
          signal,
        );
    }
  }
}

// The SDK owns the native manifest and resource mapping. Check the syntax of
// editable sources without importing extensions or starting an evaluated agent.
async function verifyNativeSources(
  directory: string,
  kind: string,
  signal: AbortSignal,
  target?: Target,
): Promise<void> {
  const python = [
    'hermes-agent-bundle',
    'deepagents-agent-bundle',
    'jiuwenswarm-agent-bundle',
  ].includes(kind);
  if (!python && kind !== 'pi-agent-bundle' && kind !== 'dify-agent-bundle')
    throw new OperationRejectedError('Unknown bundle source format: ' + kind);
  const files = await scanTree(directory);
  for (const [path, file] of Object.entries(files)) {
    signal.throwIfAborted();
    if (target && !targetEntry(target, path)) continue;
    const source = join(directory, path);
    try {
      if (python && path.endsWith('.py')) {
        await checkSyntax(
          'python3',
          [
            '-I',
            '-S',
            '-c',
            'import pathlib,sys; p=pathlib.Path(sys.argv[1]); compile(p.read_bytes(), str(p), "exec")',
            source,
          ],
          signal,
        );
      } else if (
        kind === 'pi-agent-bundle' &&
        /\.(?:c|m)?(?:js|ts)$/.test(path)
      ) {
        const text = Buffer.from(file.content, 'base64').toString('utf8');
        const code = path.endsWith('ts')
          ? stripTypeScriptTypes(text, { mode: 'transform' })
          : text;
        parse(code, {
          ecmaVersion: 'latest',
          sourceType: /\.c(?:js|ts)$/.test(path) ? 'commonjs' : 'module',
        });
      } else if (kind === 'pi-agent-bundle' && path.endsWith('.json')) {
        JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
      } else if (kind === 'dify-agent-bundle' && /\.ya?ml$/.test(path)) {
        const document = parseDocument(
          Buffer.from(file.content, 'base64').toString('utf8'),
          { uniqueKeys: true },
        );
        if (document.errors.length) throw document.errors[0];
        const workflow: unknown = document.toJS({ maxAliasCount: 100 });
        if (
          !workflow ||
          typeof workflow !== 'object' ||
          Array.isArray(workflow)
        )
          throw new Error('Expected a workflow mapping');
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        throw error;
      const reason =
        error instanceof Error && 'stderr' in error
          ? String(error.stderr)
          : String(error);
      throw new OperationRejectedError(
        path + ': ' + reason.replaceAll(source, path),
      );
    }
  }
}
