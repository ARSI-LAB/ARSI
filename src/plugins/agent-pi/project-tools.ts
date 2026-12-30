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

import { constants, lstatSync, readdirSync } from 'node:fs';
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import {
  createBashToolDefinition,
  createLocalBashOperations,
  createReadToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  defineTool,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';

// The task tree is private to this invocation. Pi executes project tools
// sequentially, including delegated turns, so Bash cannot race file checks.
export function projectPath(cwd: string, path: string): string {
  const target = resolve(cwd, path);
  if (target === cwd) return cwd;
  if (!target.startsWith(cwd + sep)) throw new Error('Outside task workspace');
  let current = cwd;
  for (const part of target.slice(cwd.length + 1).split(sep)) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))
      throw new Error('Unsupported link or special file in task workspace');
  }
  return target;
}

export function projectSkills(cwd: string): string[] {
  const path = projectPath(cwd, '.agents/skills');
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return [];
  // The SDK walks this tree itself, including nested directories.
  function check(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const child = projectPath(cwd, join(directory, entry.name));
      if (entry.isDirectory()) check(child);
    }
  }
  check(path);
  return [path];
}

export async function projectTools(
  cwd: string,
  privateDir: string,
): Promise<ToolDefinition[]> {
  const operations = {
    access: (path: string) => access(projectPath(cwd, path)),
    readFile: (path: string) => readFile(projectPath(cwd, path)),
    writeFile: (path: string, value: string) =>
      writeFile(projectPath(cwd, path), value),
    mkdir: async (path: string) => {
      await mkdir(projectPath(cwd, path), { recursive: true });
    },
  };
  const scratch = await mkdtemp(join(privateDir, 'shell-'));
  const bash = createBashToolDefinition(cwd, {
    operations: createLocalBashOperations({ shellPath: '/bin/bash' }),
    exposeSessionEnvironment: false,
    spawnHook: ({ command }) => {
      if (
        process.platform !== 'linux' ||
        !lstatSync('/usr/bin/bwrap', { throwIfNoEntry: false })
      )
        throw new Error(
          'Isolated Bash unavailable. Use read, write and edit in the task workspace.',
        );
      // Only this fixed launcher runs on the host. Pass the model command as
      // one argument and clear the environment again inside the namespace.
      return {
        cwd,
        env: {
          PROJECT: cwd,
          SCRATCH: scratch,
          NODE: process.execPath,
          TASK_COMMAND: command,
        },
        command: [
          'exec /usr/bin/env -i PATH=/opt:/usr/bin:/bin HOME=/tmp LANG=C.UTF-8',
          '/usr/bin/bwrap --die-with-parent --unshare-all --new-session',
          '--ro-bind /usr/bin /usr/bin --ro-bind /usr/lib /usr/lib --ro-bind-try /usr/lib64 /usr/lib64',
          '--ro-bind /usr/share /usr/share --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64',
          '--ro-bind "$NODE" /opt/node --dev /dev --proc /proc',
          '--bind "$SCRATCH" /tmp --bind "$PROJECT" "$PROJECT" --chdir "$PROJECT"',
          '-- /bin/bash --noprofile --norc -c "$TASK_COMMAND"',
        ].join(' '),
      };
    },
  });
  const execute = bash.execute;
  bash.execute = async (...args) => {
    const result = await execute(...args);
    const spill = result.details?.fullOutputPath;
    if (spill && result.details) {
      const path = '/tmp/' + basename(spill);
      await copyFile(
        spill,
        join(scratch, basename(spill)),
        constants.COPYFILE_EXCL,
      );
      result.details.fullOutputPath = path;
      for (const item of result.content)
        if (item.type === 'text') item.text = item.text.replaceAll(spill, path);
    }
    return result;
  };
  const tools: ToolDefinition[] = [
    defineTool(createReadToolDefinition(cwd, { operations })),
    defineTool(bash),
    defineTool(createEditToolDefinition(cwd, { operations })),
    defineTool(createWriteToolDefinition(cwd, { operations })),
  ];
  return tools.map((tool) => ({
    ...tool,
    executionMode: 'sequential',
    async execute(...args) {
      const result = await tool.execute(...args);
      return {
        ...result,
        details: {
          ...(typeof result.details === 'object' ? result.details : {}),
          isolation: tool.name === 'bash' ? 'bubblewrap' : 'project',
        },
      };
    },
  }));
}
