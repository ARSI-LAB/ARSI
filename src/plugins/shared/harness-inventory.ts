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

import { OperationRejectedError } from '../../contracts/index.js';
import { scanTree } from './file-application/target.js';
import { object, string } from '../../shared/json.js';
import { checkSourceTree } from './harness-source.js';

/** Check the complete inventory before publication, including disabled attachments. */
export async function checkHarnessInventory(
  directory: string,
  signal?: AbortSignal,
  skillFiles?: readonly string[],
) {
  await checkSourceTree(directory, signal);
  await validateSkills(directory, skillFiles);
  signal?.throwIfAborted();
}

export async function validateSkills(
  directory: string,
  skillFiles?: readonly string[],
): Promise<void> {
  const files = await scanTree(directory);
  // A Solver that supplies paths owns discovery, including ignore and stop rules.
  const declared = skillFiles && new Set(skillFiles);
  for (const [path, file] of Object.entries(files)) {
    if (
      declared
        ? !declared.has(path)
        : (!path.startsWith('skills/') && !path.includes('/skills/')) ||
          !path.endsWith('/SKILL.md')
    )
      continue;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.from(file.content, 'base64'),
      );
      const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
      if (!match) throw new Error(`Skill frontmatter is missing: ${path}`);
      const { parseDocument } = await import('yaml');
      const document = parseDocument(match[1], { uniqueKeys: true });
      if (document.errors.length)
        throw new Error(`Skill frontmatter is invalid: ${path}`);
      const frontmatter = object(document.toJS({ maxAliasCount: 0 }), path);
      string(frontmatter.name, `${path}.name`);
      string(frontmatter.description, `${path}.description`);
      if (!text.slice(match[0].length).trim())
        throw new Error(`Skill body is empty: ${path}`);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new OperationRejectedError(error.message, { cause: error });
    }
  }
}
