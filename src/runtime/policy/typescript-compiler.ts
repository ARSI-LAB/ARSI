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

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type ts from 'typescript';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import {
  object,
  string,
  strings,
  unknownKeys,
  freezeSnapshot,
} from '../../shared/json.js';
import { safeIdentifier } from './steps.js';
import { configFromDefaults, inferPolicyFields } from './typescript-schema.js';

export interface CompiledProgram {
  readonly kind: 'typescript';
  readonly source: string;
  readonly javascript: string;
  readonly checkpoints: readonly string[];
}
// A native VM timeout can interrupt Node's bookkeeping inside an async continuation.
// Check loop iterations cooperatively so execution unwinds through normal exceptions.
export const loopGuard = '__arsiCheckLoop';
function checkLoops(t: typeof ts): ts.TransformerFactory<ts.SourceFile> {
  return (context) => {
    const f = context.factory;
    const visit: ts.Visitor = (node) => {
      const visited = t.visitEachChild(node, visit, context);
      if (!t.isIterationStatement(visited, false)) return visited;
      const check = f.createExpressionStatement(
        f.createCallExpression(f.createIdentifier(loopGuard), undefined, []),
      );
      const body = f.createBlock([check, visited.statement], true);
      return t.visitEachChild(
        visited,
        (child) => (child === visited.statement ? body : child),
        context,
      );
    };
    return (file) => t.visitEachChild(file, visit, context);
  };
}

// CompilerHost receives slash-normalized paths, including on Windows.
const sdk = fileURLToPath(
  new URL(
    '../../contracts/typescript-policy.' +
      (import.meta.url.endsWith('.ts') ? 'ts' : 'd.ts'),
    import.meta.url,
  ),
).replaceAll('\\', '/');
const filename = fileURLToPath(
  new URL('./user-policy.ts', import.meta.url),
).replaceAll('\\', '/');
const load = createRequire(import.meta.url);
const cache = new Map<
  string,
  { program: CompiledProgram; declaration: JsonObject }
>();

/** Type-check against the installed SDK without executing Policy code. Revision previews run separately. */
export function compileTypescript(source: string): {
  program: CompiledProgram;
  declaration: JsonObject;
} {
  const cached = cache.get(source);
  if (cached) return cached;
  if (Buffer.byteLength(source) > 512 * 1024)
    throw new Error('policy.ts exceeds 512 KiB');
  const t: typeof ts = load('typescript');
  const opts: ts.CompilerOptions = {
    strict: true,
    skipLibCheck: true,
    types: [],
    lib: ['lib.es2022.d.ts', 'lib.es2024.promise.d.ts'],
    target: t.ScriptTarget.ES2022,
    module: t.ModuleKind.CommonJS,
    moduleResolution: t.ModuleResolutionKind.Node10,
    paths: { 'arsi/policy': [sdk] },
  };
  const tree = t.createSourceFile(filename, source, opts.target!, true);
  if (
    tree.referencedFiles.length ||
    tree.typeReferenceDirectives.length ||
    tree.libReferenceDirectives.length ||
    /@ts-(?:ignore|nocheck|expect-error)/.test(source)
  )
    throw new Error(
      'Policy type references and diagnostic suppression are unsupported',
    );
  let hasSdk = false;
  function inspect(node: ts.Node): void {
    if (t.isIdentifier(node) && node.text === loopGuard)
      throw new Error('Reserved Policy identifier ' + loopGuard);
    if (t.isImportDeclaration(node)) {
      const bindings = node.importClause?.namedBindings;
      if (
        bindings &&
        t.isNamedImports(bindings) &&
        bindings.elements.some(
          (spec) => !spec.propertyName && spec.name.text === 'definePolicy',
        )
      )
        hasSdk = true;
    }
    if (
      (t.isImportDeclaration(node) &&
        (!t.isStringLiteral(node.moduleSpecifier) ||
          node.moduleSpecifier.text !== 'arsi/policy')) ||
      t.isExportDeclaration(node) ||
      t.isImportEqualsDeclaration(node) ||
      t.isImportTypeNode(node) ||
      node.kind === t.SyntaxKind.ImportKeyword
    )
      throw new Error('policy.ts may only import arsi/policy');
    t.forEachChild(node, inspect);
  }
  inspect(tree);
  if (!hasSdk)
    throw new Error("Expected import { definePolicy } from 'arsi/policy'");
  const host = t.createCompilerHost(opts);
  // The VM supplies structuredClone and a signal instance, without browser globals.
  const globals = filename + '.globals.d.ts';
  const environment = t.createSourceFile(
    globals,
    `declare function structuredClone<T>(value: T): T;
     interface AbortSignal {
       readonly aborted: boolean;
       readonly reason: unknown;
       throwIfAborted(): void;
     }`,
    opts.target!,
  );
  const get = host.getSourceFile.bind(host);
  host.getSourceFile = (f, ...args) =>
    f === filename ? tree : f === globals ? environment : get(f, ...args);
  const check = t.createProgram([filename, globals], opts, host);
  const errors = [
    ...check.getSyntacticDiagnostics(tree),
    ...check.getSemanticDiagnostics(tree),
  ];
  if (errors.length)
    throw new Error(t.formatDiagnostics(errors.slice(0, 8), host));
  const checker = check.getTypeChecker();
  function checkBuiltins(node: ts.Node): void {
    if (t.isCallExpression(node) || t.isNewExpression(node)) {
      const target = node.expression;
      const name = target.getText(tree);
      if (
        name === 'Math.random' ||
        name === 'Date.now' ||
        (name === 'Date' &&
          (!t.isNewExpression(node) || !node.arguments?.length)) ||
        name === 'eval' ||
        name === 'Function'
      ) {
        const symbol = checker.getSymbolAtLocation(target);
        if (
          symbol?.declarations?.some((d) =>
            check.isSourceFileDefaultLibrary(d.getSourceFile()),
          )
        )
          throw new Error('Unsupported TS Policy operation: ' + name);
      }
    }
    t.forEachChild(node, checkBuiltins);
  }
  checkBuiltins(tree);
  function key(n: ts.PropertyName): string {
    if (t.isIdentifier(n) || t.isStringLiteral(n)) return n.text;
    throw new Error('Policy metadata requires literal property names');
  }
  function literal(n: ts.Expression): JsonValue {
    if (t.isStringLiteral(n) || t.isNoSubstitutionTemplateLiteral(n))
      return n.text;
    if (t.isNumericLiteral(n)) return Number(n.text);
    if (
      t.isPrefixUnaryExpression(n) &&
      n.operator === t.SyntaxKind.MinusToken &&
      t.isNumericLiteral(n.operand)
    )
      return -Number(n.operand.text);
    if (n.kind === t.SyntaxKind.NullKeyword) return null;
    if (
      n.kind === t.SyntaxKind.TrueKeyword ||
      n.kind === t.SyntaxKind.FalseKeyword
    )
      return n.kind === t.SyntaxKind.TrueKeyword;
    if (t.isArrayLiteralExpression(n)) return n.elements.map(literal);
    if (t.isObjectLiteralExpression(n))
      return Object.fromEntries(
        n.properties.map((p) => {
          if (!t.isPropertyAssignment(p))
            throw new Error('Expected a JSON property');
          return [key(p.name), literal(p.initializer)];
        }),
      );
    throw new Error(
      'Policy metadata must use JSON literals: ' + n.getText(tree).slice(0, 80),
    );
  }
  const entry = tree.statements.find(t.isExportAssignment)?.expression;
  const def =
    entry &&
    t.isCallExpression(entry) &&
    entry.expression.getText(tree) === 'definePolicy' &&
    entry.arguments[0];
  if (!def || !t.isObjectLiteralExpression(def))
    throw new Error('Expected export default definePolicy({...})');
  const fields: JsonObject = {};
  let run: ts.Node | undefined;
  for (const p of def.properties) {
    if (!p.name)
      throw new Error('Spreads in Policy declarations are unsupported');
    const name = key(p.name);
    if (
      name === 'run' &&
      (t.isMethodDeclaration(p) ||
        t.isPropertyAssignment(p) ||
        t.isShorthandPropertyAssignment(p))
    ) {
      if (run) throw new Error('Duplicate Policy run');
      run = t.isPropertyAssignment(p) ? p.initializer : p.name;
      continue;
    }
    if (!t.isPropertyAssignment(p) || name in fields)
      throw new Error('Invalid Policy field ' + name);
    fields[name] = literal(p.initializer);
  }
  if (!run) throw new Error('Policy requires run');
  if (fields.config !== undefined) {
    if (fields.configSchema !== undefined)
      throw new Error('Choose config or configSchema, not both');
    fields.configSchema = configFromDefaults(fields.config);
    delete fields.config;
  }
  inferPolicyFields(t, check, sdk, run, fields);
  unknownKeys(
    fields,
    [
      'id',
      'description',
      'require',
      'defaults',
      'input',
      'inputSchema',
      'configSchema',
      'outputSchema',
      'stateSchema',
      'checkpoints',
    ],
    'policy.ts',
  );
  const checkpoints = strings(fields.checkpoints ?? [], 'checkpoints');
  if (
    new Set(checkpoints).size !== checkpoints.length ||
    checkpoints.some((k) => !safeIdentifier.test(k))
  )
    throw new Error('Expected unique, valid checkpoint names');
  if (checkpoints.length && !fields.stateSchema)
    throw new Error(
      'Checkpoints require a typed run(ctx, state?: State) parameter or stateSchema',
    );
  const declaration: JsonObject = {
    schemaVersion: 'rsi.policy/v1',
    id: string(fields.id),
    ...(fields.description !== undefined
      ? { description: fields.description }
      : {}),
    require: Object.fromEntries(
      Object.entries(object(fields.require)).map(([k, v]) => [
        k,
        { contract: string(v) },
      ]),
    ),
    input_schema: fields.inputSchema ?? {
      type: 'object',
      additionalProperties: false,
    },
    input: fields.input ?? {},
    ...(fields.configSchema !== undefined
      ? { config_schema: fields.configSchema }
      : {}),
    ...(fields.stateSchema !== undefined
      ? { state_schema: fields.stateSchema }
      : {}),
    defaults: { memory: false, ...object(fields.defaults ?? {}) },
    output_schema: fields.outputSchema,
    typescript: source,
  };
  const javascript = t.transpileModule(source, {
    compilerOptions: opts,
    transformers: { before: [checkLoops(t)] },
  }).outputText;
  const result = freezeSnapshot({
    declaration,
    program: { kind: 'typescript' as const, source, javascript, checkpoints },
  });
  if (cache.size >= 16) cache.delete(cache.keys().next().value!);
  cache.set(source, result);
  return result;
}
