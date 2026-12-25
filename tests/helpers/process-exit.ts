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

/** Process death follows signal delivery; poll so a transient zombie is not a leak. */
export async function waitForProcessExit(
  pid: number,
  timeoutMs = 2000,
): Promise<void> {
  // setImmediate stays real under node:test mocked timers.
  const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH')
        return;
      throw error;
    }
    if (Date.now() >= deadline)
      throw new Error(`Process ${pid} is still running`);
    await yieldTurn();
  }
}
