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

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkArchitecture } from '../../scripts/check-architecture.mjs';

test('architecture checks module boundaries, public layout, and both former Runtime dependencies', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'arsi-architecture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(file, text = 'export {};\n') {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  write('package.json', '{"type":"module"}');
  write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        baseUrl: '.',
        paths: {
          '@contracts/*': ['src/contracts/*'],
          '@runtime/*': ['src/runtime/*'],
        },
      },
    }),
  );
  write(
    'tsconfig.web.json',
    JSON.stringify({
      extends: './tsconfig.json',
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' },
    }),
  );
  for (const plugin of ['proposer-agent', 'other']) {
    for (const module of ['index', 'schema', 'service'])
      write('src/plugins/' + plugin + '/' + module + '.ts');
  }
  write(
    'src/contracts/model.ts',
    "import './value.js';\nimport '../shared/standard.js';\nimport 'node:fs';",
  );
  write('src/contracts/value.ts');
  write('src/shared/standard.ts');
  write('src/runtime/storage/index.ts');
  write('src/shared/agent-project.ts');
  write('src/runtime/services/facts/evidence-packets.ts');
  write(
    'src/plugins/proposer-agent/execution-context.ts',
    "import '../../shared/standard.js';",
  );
  write('src/plugins/shared/agent-editing/index.ts');
  write(
    'src/plugins/shared/agent-editing/project.ts',
    [
      "import '../../../shared/agent-project.js';",
      "import '../../../shared/standard.js';",
    ].join('\n'),
  );
  write(
    'src/plugins/proposer-agent/service.ts',
    [
      "import { value } from '../shared/agent-editing/index.js';",
      "import './schema.js';",
      "import '@contracts/value.js';",
      "// import '../other/index.js';",
    ].join('\n'),
  );
  write(
    'src/runtime/builtins.ts',
    "export * from '../plugins/proposer-agent/index.js';",
  );
  write(
    'src/runtime/manager.ts',
    "import '../plugins/shared/agent-editing/index.js';",
  );
  write('src/entries/cli.ts', "import '../runtime/manager.js';");
  write('web/view.tsx', "import '@contracts/value.js';");
  write('examples/demo.ts');
  assert.deepEqual(checkArchitecture(root), []);

  write(
    'src/contracts/model.ts',
    [
      "import type { Storage } from '@runtime/storage/index.js';",
      "export * from '../plugins/proposer-agent/index.js';",
      "type Mode = import('../entries/cli.js').Mode;",
      "await import('../../web/view.js');",
      "require('../../examples/demo.js');",
    ].join('\n'),
  );
  write(
    'src/runtime/manager.ts',
    "import other = require('../plugins/other/index.js');",
  );
  write(
    'web/view.tsx',
    [
      "import '../src/plugins/proposer-agent/index.js';",
      "import('@runtime/storage/index.js');",
      "export { cli } from '../src/entries/cli.js';",
      "import '../examples/demo.js';",
    ].join('\n'),
  );
  write(
    'src/plugins/other/service.ts',
    [
      "import '../proposer-agent/index.js';",
      "import '../../runtime/storage/index.js';",
    ].join('\n'),
  );
  write('src/plugins/shared/helper.mjs', "import '../other/service.js';");
  write(
    'src/plugins/proposer-agent/execution-context.ts',
    [
      "import '../../runtime/services/facts/evidence-packets.js';",
      "import '../../runtime/storage/index.js';",
    ].join('\n'),
  );
  write(
    'src/plugins/shared/agent-editing/project.ts',
    "import '../../../runtime/storage/index.js';",
  );
  mkdirSync(path.join(root, 'src/plugins/incomplete'));
  const native = 'src/plugins/application-harness/native/';
  for (const name of ['index', 'schema', 'service'])
    write('src/plugins/application-harness/' + name + '.ts');
  write(native + 'example/config.ts');
  write(native + 'registry.ts', "import './example/config.js';");
  write(native + 'inventory.ts', "import './example/config.js';");
  write('src/plugins/shared/evaluator-adapter/harness-template.ts');
  write(
    'src/runtime/loaders/alternate.ts',
    "import '../../plugins/shared/evaluator-adapter/harness-template.js';",
  );
  const errors = checkArchitecture(root);
  const expected = [
    [
      'src/plugins/proposer-agent/execution-context.ts',
      1,
      'src/runtime/services/facts/evidence-packets.ts',
    ],
    [
      'src/plugins/shared/agent-editing/project.ts',
      1,
      'src/runtime/storage/index.ts',
    ],
    [native + 'inventory.ts', 1, native + 'example/config.ts'],
    [
      'src/runtime/loaders/alternate.ts',
      1,
      'src/plugins/shared/evaluator-adapter/harness-template.ts',
    ],
    ['src/contracts/model.ts', 1, 'src/runtime/storage/index.ts'],
    ['src/contracts/model.ts', 2, 'src/plugins/proposer-agent/index.ts'],
    ['src/contracts/model.ts', 3, 'src/entries/cli.ts'],
    ['src/contracts/model.ts', 4, 'web/view.tsx'],
    ['src/contracts/model.ts', 5, 'examples/demo.ts'],
    ['src/runtime/manager.ts', 1, 'src/plugins/other/index.ts'],
    ['web/view.tsx', 1, 'src/plugins/proposer-agent/index.ts'],
    ['web/view.tsx', 2, 'src/runtime/storage/index.ts'],
    ['web/view.tsx', 3, 'src/entries/cli.ts'],
    ['web/view.tsx', 4, 'examples/demo.ts'],
    ['src/plugins/other/service.ts', 1, 'src/plugins/proposer-agent/index.ts'],
    ['src/plugins/other/service.ts', 2, 'src/runtime/storage/index.ts'],
    ['src/plugins/shared/helper.mjs', 1, 'src/plugins/other/service.ts'],
    [
      'src/plugins/proposer-agent/execution-context.ts',
      2,
      'src/runtime/storage/index.ts',
    ],
  ];
  for (const [file, line, dependency] of expected) {
    assert.ok(
      errors.some((message) =>
        message.startsWith(file + ':' + line + ': ' + dependency + ':'),
      ),
      errors.join('\n'),
    );
  }
  for (const name of ['index.ts', 'schema.ts', 'service.ts']) {
    assert.ok(
      errors.some((message) =>
        message.startsWith(
          'src/plugins/incomplete/' + name + ':1: Public plugin layout',
        ),
      ),
    );
  }
  assert.equal(errors.length, expected.length + 3);
});
