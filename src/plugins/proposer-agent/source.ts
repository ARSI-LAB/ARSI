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
  const evidence = await context.readEvidence(editEvidenceRefs(input), {
    view: config.evidenceView ?? 'execution',
  });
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
