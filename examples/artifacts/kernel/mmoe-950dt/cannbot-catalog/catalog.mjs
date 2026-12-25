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

import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const [command, ...args] = process.argv.slice(2);
const indexName = 'rsi-skill-index.json';

async function run() {
  const directory = process.env.RSI_CANNBOT_SKILLS_ROOT;
  if (!directory) throw new Error('RSI_CANNBOT_SKILLS_ROOT is not set');
  const root = await realpath(directory);

  if (command === 'search') {
    const terms = [
      ...new Set(
        args
          .join(' ')
          .toLowerCase()
          .match(/[\p{L}\p{N}]+/gu),
      ),
    ];
    if (!terms.length) throw new Error('Supply one or more search terms');
    const index = JSON.parse(await readFile(join(root, indexName), 'utf8'));
    const matches = index.map((entry) => {
      const name = `${entry.path} ${entry.name}`.toLowerCase();
      const description = entry.description.toLowerCase();
      const score = terms.reduce(
        (total, term) =>
          total +
          (name.includes(term) ? 3 : Number(description.includes(term))),
        0,
      );
      return { entry, score };
    });
    process.stdout.write(
      JSON.stringify(
        matches
          .filter(({ score }) => score > 0)
          .sort((left, right) => right.score - left.score)
          .slice(0, 12)
          .map(({ entry }) => entry),
        null,
        2,
      ) + '\n',
    );
    return;
  }

  if ((command !== 'read' && command !== 'locate') || args.length !== 1)
    throw new Error('Use search TERMS, read FILE, or locate FILE');

  const [file] = args;
  const checkInside = (path) => {
    const fromRoot = relative(root, path);
    if (
      isAbsolute(fromRoot) ||
      fromRoot === '..' ||
      fromRoot.startsWith('..' + sep)
    )
      throw new Error(`Path is outside the catalog: ${file}`);
  };
  if (isAbsolute(file)) throw new Error('Use a repository-relative path');
  const path = resolve(root, file);
  checkInside(path);
  const actual = await realpath(path);
  checkInside(actual);
  if (!(await stat(actual)).isFile())
    throw new Error(`Expected a file: ${file}`);
  process.stdout.write(
    command === 'read' ? await readFile(actual, 'utf8') : actual + '\n',
  );
}

try {
  await run();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
