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

import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { nativeAgentCommand } from '../../src/plugins/shared/native-agent/executable.js';
import { runCommand } from '../../src/plugins/shared/doctor/process.js';

test(
  'Windows npm launcher uses the Node entrypoint and preserves literal arguments',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'native launcher '));
    t.after(() => rm(root, { recursive: true, force: true }));
    const script = join(root, 'package', 'cli.js');
    await mkdir(join(root, 'package'));
    await writeFile(
      script,
      'console.log(JSON.stringify(process.argv.slice(2)));',
    );
    const shim = join(root, 'fixture.cmd');
    await writeFile(
      shim,
      '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n"%_prog%" "%dp0%\\package\\cli.js" %*\r\n',
    );
    // npm also installs an extensionless POSIX shell launcher beside the .cmd.
    await writeFile(join(root, 'fixture'), '#!/bin/sh\nexit 99\n');
    const previous = process.env.PATH;
    process.env.PATH = `${root}${delimiter}${previous ?? ''}`;
    try {
      for (const name of ['fixture', shim]) {
        const launch = await nativeAgentCommand(name);
        assert.equal(launch.command, process.execPath);
        assert.deepEqual(launch.args, [script]);
        const args = [
          'space here',
          '& echo unexpected',
          '%PATH%',
          '"quoted"',
          '中文',
        ];
        const result = await runCommand(
          launch.command,
          [...launch.args, ...args],
          { signal: AbortSignal.timeout(10000) },
        );
        assert.deepEqual(JSON.parse(result.stdout), args);
      }
      await writeFile(shim, '@node "%~dp0\\package\\cli.js" %*\r\n');
      assert.deepEqual(await nativeAgentCommand(shim), {
        command: process.execPath,
        args: [script],
      });
      await writeFile(shim, '@ECHO off\r\necho unsupported\r\n');
      await assert.rejects(
        nativeAgentCommand(shim),
        /Unsupported Windows CLI launcher/,
      );
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  },
);

test(
  'Windows npm binary launcher runs the native executable without a shell',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'native binary launcher '));
    t.after(() => rm(root, { recursive: true, force: true }));
    const binary = join(root, 'opencode.exe');
    await copyFile(process.execPath, binary);
    const shim = join(root, 'opencode.cmd');
    await writeFile(shim, '@ECHO off\r\n"%dp0%\\opencode.exe" %*\r\n');
    const launch = await nativeAgentCommand(shim);
    assert.deepEqual(launch, { command: binary, args: [] });
    const values = ['literal & value', '%PATH%', '中文'];
    const result = await runCommand(
      launch.command,
      ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...values],
      { signal: AbortSignal.timeout(10000) },
    );
    assert.deepEqual(JSON.parse(result.stdout), values);
  },
);
