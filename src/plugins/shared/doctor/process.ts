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

import { spawn } from 'node:child_process';
import { join } from 'node:path';

/** No shell expansion. Abort kills the probe and waits for its exit before returning. */
export async function runCommand(
  command: string,
  args: readonly string[],
  options: {
    signal: AbortSignal;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string;
    acceptedExitCodes?: readonly number[];
    maxOutputBytes?: number;
  },
): Promise<{ stdout: string; stderr: string }> {
  options.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: 'pipe',
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    const limit = options.maxOutputBytes ?? 1024 * 1024;
    let failure: Error | undefined;
    let terminating: Promise<void> | undefined;
    const kill = (): void => {
      if (terminating) return;
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              'code' in error &&
              error.code === 'ESRCH'
            )
          )
            failure = error instanceof Error ? error : new Error(String(error));
        }
      } else if (child.pid) {
        terminating = new Promise<void>((done) => {
          const taskkill = spawn(
            join(
              process.env.SystemRoot ?? 'C:\\Windows',
              'System32',
              'taskkill.exe',
            ),
            ['/PID', String(child.pid), '/T', '/F'],
            { windowsHide: true, stdio: 'ignore' },
          );
          taskkill.once('error', (error) => {
            failure = error;
            child.kill('SIGKILL');
          });
          taskkill.once('close', () => done());
        });
      }
    };
    const collect = (stream: 'stdout' | 'stderr', data: Buffer): void => {
      if (stream === 'stdout') stdout += data.toString('utf8');
      else stderr += data.toString('utf8');
      bytes += data.byteLength;
      if (bytes > limit) {
        failure = new Error(`${command}: probe output exceeded ${limit} bytes`);
        kill();
      }
    };
    options.signal.addEventListener('abort', kill, { once: true });
    child.stdout.on('data', (data: Buffer) => collect('stdout', data));
    child.stderr.on('data', (data: Buffer) => collect('stderr', data));
    child.stdin.on('error', (error: Error) => {
      if ('code' in error && error.code === 'EPIPE') return;
      failure = error;
      kill();
    });
    child.once('error', (error) => {
      failure = error;
    });
    child.once('close', async (code) => {
      options.signal.removeEventListener('abort', kill);
      await terminating;
      if (options.signal.aborted) reject(options.signal.reason);
      else if (failure) reject(failure);
      else if (
        code === null ||
        !(options.acceptedExitCodes ?? [0]).includes(code)
      )
        reject(
          new Error(
            `${command} exited ${code}: ${stderr.trim() || stdout.trim()}`,
          ),
        );
      else resolve({ stdout, stderr });
    });
    child.stdin.end(options.input);
    if (options.signal.aborted) kill();
  });
}
