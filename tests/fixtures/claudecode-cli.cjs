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

const fs = require('node:fs');
const { spawn } = require('node:child_process');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
});
process.stdin.on('end', () => {
  const spec = JSON.parse(fs.readFileSync('fixture.json', 'utf8'));
  const audit = {
    args: process.argv.slice(2),
    input: JSON.parse(input),
    pid: process.pid,
  };
  if (spec.hang) {
    const child = spawn(
      process.execPath,
      ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],
      { stdio: 'inherit' },
    );
    audit.child = child.pid;
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
  }
  fs.writeFileSync('audit.json', JSON.stringify(audit));
  for (const event of spec.events ?? [])
    process.stdout.write(JSON.stringify(event) + '\n');
  if (spec.invalid) process.stdout.write('not-json\n');
  if (!spec.hang) process.exitCode = spec.exitCode ?? 0;
});
