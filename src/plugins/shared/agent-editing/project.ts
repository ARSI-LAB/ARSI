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

import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import type { JsonObject, RuntimeContext } from '../../../contracts/index.js';
import {
  publishAgentProject,
  projectMarker,
} from '../../../shared/agent-project.js';
import { excludedArtifactEntries } from '../../../shared/artifact-entries.js';
import { object } from '../../../shared/json.js';
import { safePath } from '../file-application/target.js';

export type AgentRole = {
  name: string;
  description: string;
  prompt: string;
};

export { projectMarker };
export const roleNamePattern = '^[a-z0-9]+(?:-[a-z0-9]+)*$';
const validName = new RegExp(roleNamePattern);

function toml(value: string): string {
  return JSON.stringify(value).replaceAll('\u007f', '\\u007f');
}

export async function prepareAgentProject(
  context: RuntimeContext,
  prompt: string,
  files: JsonObject,
  skills: readonly string[],
  roles: readonly AgentRole[],
  directories?: Readonly<Record<string, string | null>>,
): Promise<string> {
  await mkdir(context.directory, { recursive: true });
  const staging = await mkdtemp(join(context.directory, 'agent-input-'));
  const write = async (path: string, content: string): Promise<void> => {
    const relativePath = safePath(path);
    if (
      relativePath
        .split('/')
        .some((part) => excludedArtifactEntries.includes(part))
    )
      throw new Error(`Agent project file cannot be captured: ${path}`);
    const destination = join(staging, relativePath);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content, { flag: 'wx' });
  };
  try {
    const skillNames = new Set<string>();
    const skillManifest: Array<{
      name: string;
      description: string;
      path: string;
    }> = [];
    for (const directory of skills) {
      const root = await lstat(directory);
      if (!root.isDirectory())
        throw new Error(`Expected a skill directory: ${directory}`);
      const entry = join(directory, 'SKILL.md');
      if (!(await lstat(entry)).isFile())
        throw new Error(`Expected a regular SKILL.md: ${entry}`);
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(
        await readFile(entry, 'utf8'),
      );
      if (!frontmatter) throw new Error(`Missing skill frontmatter: ${entry}`);
      const metadata = object(parse(frontmatter[1]!));
      const { name, description } = metadata;
      if (
        typeof name !== 'string' ||
        !validName.test(name) ||
        typeof description !== 'string' ||
        !description.trim()
      )
        throw new Error(`Invalid skill name or description: ${entry}`);
      if (skillNames.has(name))
        throw new Error(`Duplicate skill name: ${name}`);
      skillNames.add(name);
      skillManifest.push({
        name,
        description,
        path: `.agents/skills/${name}`,
      });
      const artifact = await context.artifacts.capture(directory);
      for (const native of ['.agents', '.claude'])
        await context.artifacts.materialize(
          artifact,
          join(staging, native, 'skills', name),
        );
    }
    if (skillManifest.length)
      await write(
        'context/skills.json',
        JSON.stringify({ skills: skillManifest }, null, 2) + '\n',
      );
    const roleNames = new Set<string>();
    for (const role of roles) {
      if (!validName.test(role.name) || roleNames.has(role.name))
        throw new Error(`Invalid or duplicate agent role: ${role.name}`);
      roleNames.add(role.name);
      const body = await readFile(role.prompt, 'utf8');
      if (!role.description.trim() || !body.trim())
        throw new Error(
          `Agent role ${role.name} requires a description and instructions`,
        );
      await write(`roles/${role.name}.md`, body);
      await write(
        `.claude/agents/${role.name}.md`,
        `---\n${stringify({ name: role.name, description: role.description })}---\n${body}\n`,
      );
      const roleConfig = (instructions: string): string =>
        `name = ${toml(role.name)}\ndescription = ${toml(role.description)}\ndeveloper_instructions = ${toml(instructions)}\n`;
      await write(`.codex/agents/${role.name}.toml`, roleConfig(body));
      // TRAE children inherit the parent's AGENTS.md and may still have the Agent tool.
      await write(
        `.trae/agents/${role.name}.toml`,
        roleConfig(
          `You are the ${role.name} subagent. Complete only your assigned task. Do not repeat the main task or delegate further.\n\n${body}`,
        ) + '\n[features]\nmulti_agent = false\nmulti_agent_v2 = false\n',
      );
    }
    const catalog = roles.length
      ? '\n\n## Delegation\n\n' +
        'Only the main agent may delegate tasks or propose final edits. ' +
        'For self-contained tasks, select a role below using subagent (Pi), spawn_agent (Codex), Agent (Claude Code and TRAE CLI), or a native DSH subagent reading roles/<name>.md.\n\n' +
        'Subagents complete their assigned tasks directly in this shared project and return findings.\n\n' +
        roles
          .map(({ name, description }) => `- ${name}: ${description}`)
          .join('\n')
      : '';
    const instructions = `${prompt.trimEnd()}${catalog}\n`;
    if (Buffer.byteLength(instructions) > 24 * 1024) {
      await write('context/instructions.md', prompt);
      await write(
        'AGENTS.md',
        `Read context/instructions.md before beginning the task.${catalog}\n`,
      );
    } else {
      await write('AGENTS.md', instructions);
    }
    await write(
      'CLAUDE.md',
      await readFile(join(staging, 'AGENTS.md'), 'utf8'),
    );
    await write(projectMarker, '');
    for (const [path, content] of Object.entries(files)) {
      if (typeof content !== 'string')
        throw new Error(`Expected text for project file ${path}`);
      await write(path, content);
    }
    for (const [path, artifact] of Object.entries(directories ?? {})) {
      const directory = join(staging, safePath(path));
      if (artifact) await context.artifacts.materialize(artifact, directory);
    }
    return await publishAgentProject(
      staging,
      context.directory,
      context.artifacts,
    );
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
