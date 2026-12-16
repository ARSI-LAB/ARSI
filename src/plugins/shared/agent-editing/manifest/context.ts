import { readFile } from 'node:fs/promises';
import {
  changeManifestSchema,
  type Candidate,
  type ChangeManifest,
  type RuntimeContext,
  type ProposerInput,
} from '../../../../contracts/index.js';
import { capturePaths, projectJson } from '../project.js';
import { parseTarget } from '../../file-application/target.js';
import { object, string, strings } from '../../../../shared/json.js';
import { parseConfig } from '../../../../shared/schema.js';
import { projectTraces } from '../trace-search/execution-index.js';
import {
  type ActiveChanges,
  activeChanges,
  readTree,
  rollbackPlan,
} from '../rollback/verification.js';
import {
  type EditingSnapshot,
  agentEvidencePath,
  editEvidenceRefs,
  runEditProject,
} from '../index.js';
import type { AgentRole } from '../project.js';
import type { AgentEditingConfig } from '../schema.js';
import { validateDelivery } from './delivery.js';

type ManifestOptions = { traceSearch?: boolean; rollback?: boolean };

// Each committed manifest points directly to its predecessor on this branch.
async function readManifests(
  ctx: RuntimeContext,
  child: Candidate,
  ref: string | null,
) {
  const seen = new Set<string>();
  const past: {
    round: number;
    parent: Candidate;
    parentMeasurementRefs: string[];
    manifest: ChangeManifest;
    patchSetRef: string | null;
  }[] = [];
  while (ref) {
    ctx.signal.throwIfAborted();
    if (seen.has(ref)) throw new Error('Cyclic manifest history');
    seen.add(ref);
    const record = object(await ctx.artifacts.readJson(ref));
    if (
      record.experimentId !== ctx.experimentId ||
      record.candidateRef !== child.ref ||
      !child.parentRef ||
      record.parentCandidateRef !== child.parentRef ||
      typeof record.round !== 'number'
    )
      throw new Error('Manifest is outside the selected candidate lineage');
    const diff = object(await ctx.artifacts.readJson(string(record.diffRef)));
    if (
      diff.candidateRef !== child.ref ||
      diff.parentCandidateRef !== child.parentRef
    )
      throw new Error('Manifest diff does not belong to its candidate');
    const parent = await ctx.readCandidate(child.parentRef);
    if (
      parent.ref !== child.parentRef ||
      parent.experimentId !== ctx.experimentId
    )
      throw new Error('Invalid historical candidate');
    const { changes, patterns, responses } = record;
    past.push({
      parent,
      round: record.round,
      parentMeasurementRefs: strings(record.parentMeasurementRefs),
      manifest: parseConfig<ChangeManifest>(
        changeManifestSchema,
        { changes, patterns, responses },
        'historical manifest',
      ),
      patchSetRef:
        record.patchSetRef == null ? null : string(record.patchSetRef),
    });
    child = parent;
    ref =
      record.previousManifestRef === null
        ? null
        : string(record.previousManifestRef);
  }
  return past.reverse();
}

export async function proposalContext(
  ctx: RuntimeContext,
  input: ProposerInput,
  config: ManifestOptions,
  scores: boolean,
) {
  const parent = await ctx.readCandidate(input.parent);
  if (parent.ref !== input.parent || parent.experimentId !== ctx.experimentId)
    throw new Error('Invalid parent candidate');
  const { previousManifestRef, round, k, trainTaskIds, ...observations } =
    input.observations ?? {};
  const head =
    previousManifestRef == null
      ? null
      : string(previousManifestRef, 'previousManifestRef');
  const past = await readManifests(ctx, parent, head);
  const currentRound = past.length;
  if (round !== undefined && round !== currentRound + 1)
    throw new Error('Proposal round does not match manifest history');
  if (k !== undefined && k !== input.evidenceRefs.length)
    throw new Error('Expected k training measurements');
  if (config.traceSearch && !input.evidenceRefs.length)
    throw new Error('Missing training evidence');
  const taskIds = strings(trainTaskIds ?? []);
  if (new Set(taskIds).size !== taskIds.length)
    throw new Error('Duplicate training task IDs');
  const dirs: Record<string, string> = {};
  const files: Record<string, string> = {};
  for (const [i, edit] of past.entries()) {
    if (edit.round !== i + 1)
      throw new Error('Invalid historical manifest round');
    files['context/history/H' + edit.round + '/manifest.json'] = projectJson(
      edit.manifest,
    );
    if (config.rollback)
      dirs['context/history/H' + i + '/candidate'] = edit.parent.artifactRef;
  }
  for (const [i, source] of (input.sources ?? []).entries()) {
    const candidate = await ctx.readCandidate(source.candidateRef);
    if (candidate.experimentId !== ctx.experimentId)
      throw new Error('Invalid edit source');
    dirs['sources/' + i] = candidate.artifactRef;
  }
  const base = await readTree(ctx, parent.artifactRef);
  const active: ActiveChanges = config.rollback
    ? await activeChanges(ctx, past)
    : new Map();
  if (config.rollback) {
    dirs['context/history/H' + currentRound + '/candidate'] =
      parent.artifactRef;
    files['tools/changes.mjs'] = await readFile(
      new URL('../rollback/changes.mjs', import.meta.url),
      'utf8',
    );
    files['tools/data/patches.json'] = projectJson(rollbackPlan(base, active));
    files['tools/data/change-index.json'] = projectJson(
      [...active.values()].map(({ change, round }) => ({
        changeId: change.changeId,
        round,
      })),
    );
  }
  const traces = config.traceSearch
    ? await projectTraces(ctx, input, {
        scores,
        taskIds,
        past: past.map((edit) => ({
          candidateRef: edit.parent.ref,
          refs: edit.parentMeasurementRefs,
          targets: new Set(
            edit.manifest.changes.flatMap((c) =>
              c.action === 'revert' ? [] : c.targetTasks,
            ),
          ),
        })),
      })
    : undefined;
  Object.assign(files, traces?.files);
  const target = parseTarget((await ctx.applicationMetadata()).target);
  const limits = { ...input.editConstraints };
  for (const field of ['maxChangedFiles', 'maxChangedBytes'] as const) {
    const cap = target[field];
    if (cap !== undefined)
      limits[field] = Math.min(
        cap,
        typeof limits[field] === 'number' ? limits[field] : cap,
      );
  }
  const priorPatterns = new Map(
    past.flatMap(({ manifest }) =>
      manifest.patterns.map((p) => [p.patternId, p] as const),
    ),
  );
  files['context/input.json'] = projectJson({
    currentRound,
    ...(Object.keys(observations).length ? { observations } : {}),
    ...(input.sources?.length
      ? {
          sources: input.sources.map((source, i) => ({
            ...source,
            path: 'sources/' + i,
          })),
        }
      : {}),
    edit: {
      entries: target.entries.map(
        ({ description: _description, ...rule }) => rule,
      ),
      protected: target.protected,
      limits,
    },
  });
  files['tools/data/manifest-schema.json'] = projectJson(changeManifestSchema);
  const capture = capturePaths(input.maxCandidates, 'delivery');
  const template = projectJson({ patterns: [], changes: [], responses: [] });
  for (const path of capture) {
    files[path + '/change-manifest.json'] = template;
    dirs[path + '/candidate'] = parent.artifactRef;
  }
  return {
    capture,
    target,
    parent,
    past,
    active,
    base,
    input: {
      ...input,
      round: currentRound + 1,
      trainTaskIds: traces?.taskIds ?? taskIds,
      previousManifestRef: head,
    },
    rollback: !!config.rollback,
    traces,
    files,
    dirs,
    priorPatterns,
  };
}
export type ProposalContext = Awaited<ReturnType<typeof proposalContext>>;

type Delivery = Awaited<ReturnType<typeof validateDelivery>>;

export async function requestManifestEdit(
  config: AgentEditingConfig & {
    subagents?: AgentRole[];
    editing?: ManifestOptions;
  },
  request: ProposerInput,
  ctx: RuntimeContext,
  message: string,
): Promise<{
  parent: Candidate;
  snapshot: EditingSnapshot;
  validate: (ref: string, signal: AbortSignal) => Promise<Delivery>;
}> {
  const options = config.editing ?? {};
  const proposal = await proposalContext(
    ctx,
    request,
    options,
    config.evidenceView === 'training',
  );
  const { parent, input, capture, files, dirs } = proposal;
  if (!options.traceSearch) {
    files[agentEvidencePath] = JSON.stringify(
      await ctx.readEvidence(editEvidenceRefs(request), {
        view: config.evidenceView ?? 'execution',
      }),
    );
  }
  const guide = [
    'Read context/input.json and treat context and sources as read-only evidence.',
    'For each proposal, edit candidate/ and change-manifest.json together inside ' +
      capture.join(', ') +
      '. See tools/data/manifest-schema.json.',
    'Deliver at least one changed candidate. Leave unused slots unchanged.',
    options.traceSearch
      ? 'Use node tools/trace.mjs help to search authorized executions.'
      : 'Read context/measurements.json for the supplied evidence.',
    options.rollback
      ? 'Use node tools/changes.mjs help for history and rollback.' +
        (input.maxCandidates
          ? ' Supply --slot 01, 02, etc. for each candidate.'
          : '')
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  const checked = new Map<string, Delivery>();
  async function validate(ref: string, signal: AbortSignal) {
    const prior = checked.get(ref);
    if (prior !== undefined) return prior;
    const delivery = await validateDelivery(
      ctx.extend({ signal }),
      ref,
      proposal,
    );
    checked.set(ref, delivery);
    return delivery;
  }
  const snapshot = await runEditProject(
    config,
    ctx,
    { message, capture, files, dirs, guide, roles: config.subagents ?? [] },
    {
      async validateFile(path, ref, signal) {
        if (!capture.includes(path)) throw new Error('Unexpected capture path');
        await validate(ref, signal);
      },
    },
  );
  return { parent, snapshot, validate };
}
