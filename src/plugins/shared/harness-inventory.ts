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
