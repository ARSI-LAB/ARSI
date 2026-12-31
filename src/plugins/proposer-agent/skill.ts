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

import type {
  Candidate,
  ProposerInput,
  ProposerOutput,
  RuntimeContext,
} from '../../contracts/index.js';
import {
  OperationRejectedError,
  parseFileTree,
} from '../../contracts/index.js';
import { object, string, unknownKeys } from '../../shared/json.js';
import {
  editEvidenceRefs,
  loadAgentPrompt,
} from '../shared/agent-editing/index.js';
import { requestJsonProposal, editTree } from './json-proposal.js';
import { prepareAgentProject } from '../shared/agent-editing/project.js';
import type { AgentEditingConfig } from './schema.js';

export function parseProposal(text: string) {
  const value = object(
    JSON.parse(text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/u, '$1')),
    'skill',
  );
  unknownKeys(value, ['name', 'description', 'body'], 'skill');
  const name = string(value.name);
  const description = string(value.description).trim();
  const body = string(value.body).trim();
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) ||
    name.length > 64 ||
    !description ||
    !body
  )
    throw new OperationRejectedError('Invalid skill proposal');
  const markdown = [
    '---',
    'name: ' + JSON.stringify(name),
    'description: ' + JSON.stringify(description),
    '---',
    '',
    body,
    '',
  ].join('\n');
  if (Buffer.byteLength(markdown) > 65536)
    throw new OperationRejectedError('Skill exceeds size limit');
  return {
    path: 'skills/' + name + '/SKILL.md',
    description,
    base64: Buffer.from(markdown).toString('base64'),
  };
}

export async function proposeSkill(
  config: AgentEditingConfig,
  context: RuntimeContext,
  input: ProposerInput,
  parent: Candidate,
): Promise<ProposerOutput> {
  const tree = parseFileTree(
    await context.artifacts.readJson(parent.artifactRef),
  );
  const project = tree.files.some((f) => f.path.startsWith('source/'));
  const prompt = await loadAgentPrompt(config);
  const cwd = await prepareAgentProject(context, prompt, {}, [], []);
  const evidence = await context.readEvidence(editEvidenceRefs(input), {
    view: config.evidenceView ?? 'execution',
    ...(config.evidenceMaxBytes === undefined
      ? {}
      : { maxBytes: config.evidenceMaxBytes }),
  });
  const skills = tree.files
    .filter((f) =>
      /^(?:resources\/)?skills\/[a-z0-9-]+\/SKILL\.md$/u.test(f.path),
    )
    .map((f) => Buffer.from(f.base64, 'base64').toString('utf8'));
  return requestJsonProposal(
    config,
    context,
    input,
    parent,
    {
      cwd,
      message: [
        prompt,
        input.goal,
        JSON.stringify({ evidence, skills }).slice(0, 64000),
      ].join('\n\n'),
      tools: [],
    },
    (text) => {
      const proposal = parseProposal(text);
      const { description, base64 } = proposal;
      const path = (project ? 'resources/' : '') + proposal.path;
      return editTree(tree, path, base64, description);
    },
  );
}
