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

import { proposerEvidence } from './harness.js';
import {
  parseTarget,
  canModifyTargetFile,
} from '../shared/file-application/target.js';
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

export async function proposeSingleSource(
  config: AgentEditingConfig,
  context: RuntimeContext,
  input: ProposerInput,
  parent: Candidate,
  rawTarget: unknown,
): Promise<ProposerOutput | undefined> {
  const target = parseTarget(rawTarget);
  const entry = target.entries[0];
  if (
    target.entries.length !== 1 ||
    entry?.kind !== 'directory' ||
    entry.path !== 'source' ||
    entry.include.length !== 1 ||
    entry.changes.length !== 1 ||
    entry.changes[0] !== 'modify'
  )
    return;
  const path = 'source/' + entry.include[0];
  if (!canModifyTargetFile(target, path)) return;
  const tree = parseFileTree(
    await context.artifacts.readJson(parent.artifactRef),
  );
  const file = tree.files.find((f) => f.path === path);
  if (!file || file.base64.length > 84000) return;
  const bytes = Buffer.from(file.base64, 'base64');
  if (bytes.includes(0) || !Buffer.from(bytes.toString()).equals(bytes)) return;
  const prompt = await loadAgentPrompt(config);
  const cwd = await prepareAgentProject(context, prompt, {}, [], []);
  const evidence =
    (await proposerEvidence(config, context, true))?.summary ??
    (await context.readEvidence(editEvidenceRefs(input), {
      view: config.evidenceView ?? 'execution',
    }));
  return requestJsonProposal(
    config,
    context,
    input,
    parent,
    {
      cwd,
      tools: [],
      message: [
        input.goal,
        'The sole authorized file is supplied below. Do not use tools. Return only a JSON object with two string fields, content (complete updated file) and description (brief rationale). Preserve the interface and avoid task-specific answers.',
        JSON.stringify({ path, content: bytes.toString(), evidence }),
      ].join('\n\n'),
    },
    (text) => {
      const value = object(
        JSON.parse(
          text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/u, '$1'),
        ),
      );
      unknownKeys(value, ['content', 'description'], 'source');
      const content = string(value.content);
      if (content.includes('\0') || Buffer.byteLength(content) > 65536)
        throw new OperationRejectedError('Invalid single-file source proposal');
      return editTree(
        tree,
        path,
        Buffer.from(content).toString('base64'),
        string(value.description),
      );
    },
  );
}
