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

import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { chmod, copyFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';

let windowsLauncher: Promise<string> | undefined;

async function compileWindowsLauncher(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rsi-node-fixture-'));
  process.once('exit', () => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'launcher.cs');
  const executable = join(root, 'launcher.exe');
  await writeFile(
    source,
    String.raw`
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.RegularExpressions;

static class FixtureLauncher {
  static string Quote(string argument) {
    // Double backslashes immediately before a quote or the end of the argument.
    return "\"" + Regex.Replace(argument, @"(\\*)(""|$)", match =>
      match.Groups[1].Value + match.Groups[1].Value +
      (match.Groups[2].Value == "\"" ? "\\\"" : "")) + "\"";
  }

  static int Main(string[] args) {
    string script = Path.ChangeExtension(Assembly.GetExecutingAssembly().Location, ".mjs");
    string arguments = Quote(script) + " " + String.Join(" ", Array.ConvertAll(args, Quote));
    var start = new ProcessStartInfo(@"${process.execPath.replaceAll('"', '""')}", arguments);
    start.UseShellExecute = false;
    using (Process child = Process.Start(start)) {
      child.WaitForExit();
      return child.ExitCode;
    }
  }
}
`,
  );
  // The Windows SDK process runner already depends on Windows PowerShell and
  // .NET Framework. Use its compiler to turn the fixture into a CreateProcess target.
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  await promisify(execFile)(
    join(systemRoot, 'Microsoft.NET/Framework/v4.0.30319/csc.exe'),
    ['/nologo', '/codepage:65001', `/out:${executable}`, source],
    { windowsHide: true },
  );
  return executable;
}

export async function prepareNodeFixture(scriptPath: string): Promise<string> {
  if (process.platform !== 'win32') {
    await chmod(scriptPath, 0o755);
    return scriptPath;
  }
  windowsLauncher ??= compileWindowsLauncher();
  const executable = join(
    dirname(scriptPath),
    basename(scriptPath, '.mjs') + '.exe',
  );
  await copyFile(await windowsLauncher, executable);
  return executable;
}
