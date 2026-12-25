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

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

function boundaryViolation(source, target) {
  const native = 'src/plugins/application-harness/native/';
  if (
    source.startsWith(native) &&
    !source.slice(native.length).includes('/') &&
    !['registry.ts', 'index.ts'].includes(source.slice(native.length)) &&
    target.startsWith(native) &&
    target.slice(native.length).includes('/')
  )
    return 'Register installation-specific behavior through the native registry.';
  if (
    source.startsWith('src/runtime/') &&
    target.endsWith('/harness-template.ts') &&
    source !== 'src/runtime/loaders/harness-recipe.ts'
  )
    return 'Use the common Harness recipe preparation path.';
  if (target.startsWith('examples/'))
    return 'Source and web modules cannot depend on examples. Move reusable code into its owning source module.';
  if (
    source.startsWith('src/contracts/') &&
    /^(src\/(runtime|plugins|entries)|web)\//.test(target)
  )
    return 'Contracts cannot import implementations. Define the shared type in contracts and inject its implementation.';
  if (
    source.startsWith('web/') &&
    /^src\/(runtime|plugins|entries)\//.test(target)
  )
    return 'The web client must use public contracts and the management API.';
  const plugin = /^src\/plugins\/([^/]+)\//;
  const owner = source.match(plugin)?.[1];
  const dependency = target.match(plugin)?.[1];
  if (dependency && dependency !== 'shared') {
    if (
      source.startsWith('src/runtime/') &&
      source !== 'src/runtime/builtins.ts'
    )
      return 'Only runtime/builtins.ts assembles concrete plugins. Use the registry or a contract.';
    if (owner && owner !== dependency)
      return 'Plugins cannot import another concrete plugin. Move shared behavior into plugins/shared or call a contract.';
  }
  if (owner && target.startsWith('src/runtime/'))
    return 'Plugins must use RuntimeContext or public contracts for runtime services.';
}

function moduleLiteral(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  )
    return node.arguments[0];
}

export function checkArchitecture(root) {
  const errors = [];
  const portable = (file) => relative(root, file).split(sep).join('/');
  const plugins = join(root, 'src/plugins');
  if (existsSync(plugins)) {
    for (const dir of readdirSync(plugins, { withFileTypes: true })) {
      if (!dir.isDirectory() || dir.name === 'shared') continue;
      for (const required of ['index.ts', 'schema.ts', 'service.ts']) {
        const file = join(plugins, dir.name, required);
        if (!ts.sys.fileExists(file))
          errors.push(
            `${portable(file)}:1: Public plugin layout requires ${required}. Provide the plugin entry point, schema and service in their owning files.`,
          );
      }
    }
  }
  for (const [layer, configName] of [
    ['src', 'tsconfig.json'],
    ['web', 'tsconfig.web.json'],
  ]) {
    const config = ts.readConfigFile(join(root, configName), ts.sys.readFile);
    if (config.error)
      throw new Error(
        ts.flattenDiagnosticMessageText(config.error.messageText, '\n'),
      );
    const { options } = ts.parseJsonConfigFileContent(
      config.config,
      ts.sys,
      root,
    );
    const cache = ts.createModuleResolutionCache(root, (s) => s, options);
    for (const path of ts.sys.readDirectory(join(root, layer), [
      '.ts',
      '.tsx',
      '.mts',
      '.cts',
      '.js',
      '.jsx',
      '.mjs',
      '.cjs',
    ])) {
      const source = portable(path);
      const ast = ts.createSourceFile(
        path,
        readFileSync(path, 'utf8'),
        ts.ScriptTarget.Latest,
        false,
      );
      function visit(node) {
        const literal = moduleLiteral(node);
        if (literal && ts.isStringLiteralLike(literal)) {
          const specifier = literal.text;
          if (
            specifier === 'arsi-evaluator' &&
            (source.startsWith('src/shared/') ||
              source.startsWith('src/runtime/'))
          )
            errors.push(
              source + ': Keep Evaluator SDK calls in plugin adapters.',
            );
          const result = ts.resolveModuleName(
            specifier,
            path,
            options,
            ts.sys,
            cache,
          ).resolvedModule;
          const targetPath =
            result?.resolvedFileName ??
            (specifier.startsWith('.')
              ? resolve(dirname(path), specifier)
              : undefined);
          if (targetPath) {
            const target = portable(targetPath);
            const message = boundaryViolation(source, target);
            if (message)
              errors.push(
                `${source}:${ast.getLineAndCharacterOfPosition(literal.getStart(ast)).line + 1}: ${target}: ${message}`,
              );
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
    }
  }
  return errors;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const errors = checkArchitecture(process.cwd());
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  }
}
