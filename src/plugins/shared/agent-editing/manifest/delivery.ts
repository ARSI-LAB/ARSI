import { targetEntry } from '../../file-application/target.js';
import { object } from '../../../../shared/json.js';
import {
  OperationRejectedError,
  changeManifestSchema,
  parseFileTree,
  type EditCitation,
  type ChangeManifest,
  type RuntimeContext,
} from '../../../../contracts/index.js';
import {
  filesByPath,
  changedFilePaths,
} from '../../../../shared/file-tree-diff.js';
import { parseConfig, validate } from '../../../../shared/schema.js';
import { verifyCitation } from '../trace-search/execution-index.js';
import { taskAlias } from '../trace-search/evidence.js';
import { captureEdits, type PatchSet } from '../rollback/patches.js';
import { verifyPatches } from '../rollback/verification.js';
import type { ProposalContext } from './context.js';
import { validateCandidateEdit } from '../commit.js';

function checkResponses(
  manifest: ChangeManifest,
  targets: ReadonlySet<string> | ReadonlyMap<string, unknown>,
): void {
  const { changes, responses } = manifest;
  const addressed = new Set<string>();
  for (const r of responses) {
    if (addressed.has(r.targetChangeId) || !targets.has(r.targetChangeId))
      throw new Error(
        'Unknown or duplicate response target ' + r.targetChangeId,
      );
    addressed.add(r.targetChangeId);
    const revert = changes.find((c) => c.revertsChangeId === r.targetChangeId);
    const replacement = changes.find((c) =>
      c.supersedesChangeIds?.includes(r.targetChangeId),
    );
    const result = revert ?? replacement;
    if (result) {
      if (
        (revert ? 'revert' : 'replace') !== r.disposition ||
        r.resultingChangeIds.length !== 1 ||
        r.resultingChangeIds[0] !== result.changeId ||
        (revert && r.reason !== revert.rationale)
      )
        throw new Error(
          'Response does not describe the actual change: ' + r.targetChangeId,
        );
    } else if (
      r.resultingChangeIds.length ||
      ['revert', 'replace'].includes(r.disposition)
    )
      throw new Error('Response lacks a matching edit: ' + r.targetChangeId);
  }
  for (const id of changes.flatMap((c) =>
    c.revertsChangeId ? [c.revertsChangeId] : (c.supersedesChangeIds ?? []),
  ))
    if (!addressed.has(id))
      throw new Error('Address previous change ' + id + ' in responses');
}

function checkManifest(manifest: ChangeManifest, proposal: ProposalContext) {
  const { input } = proposal;
  const { changes, patterns } = manifest;
  const ids = new Set(
    proposal.past.flatMap((r) => r.manifest.changes.map((c) => c.changeId)),
  );
  checkResponses(manifest, proposal.rollback ? proposal.active : ids);
  const known = new Set<string>();
  const aliases = new Map(
    input.trainTaskIds.map((id, i) => [taskAlias(i), id]),
  );
  const actual = new Set(input.trainTaskIds);
  function resolve(cite: EditCitation, location: string, currentOnly = false) {
    try {
      const set =
        currentOnly ||
        cite.round === undefined ||
        cite.round === proposal.traces?.set.round
          ? proposal.traces?.set
          : proposal.traces?.earlier.get(cite.round);
      if (!set) throw new Error('Unknown training round ' + cite.round);
      const alias = aliases.get(cite.taskId);
      if (alias && alias !== cite.taskId && actual.has(cite.taskId))
        throw new Error('Ambiguous taskId ' + cite.taskId);
      const resolved = verifyCitation(set, {
        ...cite,
        taskId: alias ?? cite.taskId,
      });
      // Persist canonical identities even when a local alias was supplied.
      cite.taskId = resolved.taskId;
      cite.path = resolved.path;
      cite.attemptId = resolved.attemptId;
    } catch (error) {
      throw new Error(
        location +
          ': ' +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      );
    }
  }
  manifest.responses.forEach((row, i) =>
    row.citations?.forEach((c, j) =>
      resolve(c, 'responses[' + i + '].citations[' + j + ']', true),
    ),
  );
  patterns.forEach((p, i) => {
    if (known.has(p.patternId))
      throw new Error('Duplicate patternId ' + p.patternId);
    const prior = proposal.priorPatterns.get(p.patternId);
    if (
      prior &&
      (p.trigger !== prior.trigger ||
        p.observedFailure !== prior.observedFailure)
    )
      throw new Error(
        'Keep the existing trigger and failure for ' + p.patternId,
      );
    p.citations.forEach((c, j) =>
      resolve(c, 'patterns[' + i + '].citations[' + j + ']'),
    );
    p.counterEvidence.forEach((c, j) =>
      resolve(c, 'patterns[' + i + '].counterEvidence[' + j + ']'),
    );
    if (
      !p.citations.some(
        (c) => c.round === undefined || c.round === proposal.traces?.set.round,
      )
    )
      throw new Error('Each pattern needs current training evidence');
    known.add(p.patternId);
  });
  for (const c of changes) {
    for (const field of ['targetTasks', 'riskTasks'] as const) {
      const tasks = c[field].map((t) =>
        actual.has(t) ? t : (aliases.get(t) ?? t),
      );
      if (new Set(tasks).size !== tasks.length)
        throw new Error('Duplicate tasks in ' + field);
      c[field] = tasks;
    }
    if (ids.has(c.changeId))
      throw new Error('Duplicate changeId ' + c.changeId);
    ids.add(c.changeId);
    if (c.atomic && !c.groupId)
      throw new Error('An atomic change needs a groupId');
    if (
      c.groupId &&
      changes.some((x) => x.groupId === c.groupId && !!x.atomic !== !!c.atomic)
    )
      throw new Error('Inconsistent atomic group');
    if (!proposal.rollback && (c.action === 'revert' || c.supersedesChangeIds))
      throw new Error('Rollback is disabled');
    for (const path of c.files) {
      const rule = targetEntry(proposal.target, path);
      if (!rule || (rule.component ?? 'file') !== c.componentLayer)
        throw new Error(
          'File does not match component layer ' + c.componentLayer,
        );
      if (rule.requireComponentIds && !c.componentIds.length)
        throw new Error('Missing component IDs for ' + path);
    }
    if (
      proposal.traces &&
      c.action !== 'revert' &&
      (!c.patternIds.length || !c.targetTasks.length)
    )
      throw new Error('A change requires current evidence and target tasks');
    if ([...c.targetTasks, ...c.riskTasks].some((t) => !actual.has(t)))
      throw new Error('Use only training task IDs for targets and risks');
    if (c.expectedBehavior.trim() === c.expectedOutcome.trim())
      throw new Error('Separate expected behavior from task outcome');
    if (c.action === 'revert') continue;
    if (c.patternIds.some((id) => !known.has(id)))
      throw new Error(
        'Cite current execution evidence for every pattern in ' + c.changeId,
      );
  }
}
export async function validateDelivery(
  ctx: RuntimeContext,
  ref: string,
  proposal: ProposalContext,
) {
  const { input } = proposal;
  const tree = parseFileTree(await ctx.artifacts.readJson(ref));
  const entry = tree.files.find((f) => f.path === 'change-manifest.json');
  if (
    !entry ||
    tree.files.some((f) => f !== entry && !f.path.startsWith('candidate/'))
  )
    throw new OperationRejectedError(
      'Deliver only candidate/ and change-manifest.json',
    );
  const files = tree.files
    .filter((f) => f !== entry)
    .map((f) => ({ ...f, path: f.path.slice('candidate/'.length) }));
  if (!files.length)
    throw new OperationRejectedError('Missing candidate directory');
  const child = filesByPath(files);
  let manifest: ChangeManifest, patches: PatchSet | undefined;
  try {
    const raw = object(
      JSON.parse(
        new TextDecoder('utf8', { fatal: true }).decode(
          Buffer.from(entry.base64, 'base64'),
        ),
      ),
    );
    if (
      input.maxCandidates !== undefined &&
      Object.keys(raw).every((k) =>
        ['patterns', 'changes', 'responses'].includes(k),
      ) &&
      Object.values(raw).every((v) => Array.isArray(v) && !v.length) &&
      ![...changedFilePaths(proposal.base, child)].length
    )
      return null;
    manifest = parseConfig<ChangeManifest>(
      changeManifestSchema,
      raw,
      'change-manifest.json',
    );
    checkManifest(manifest, proposal);
    // Alias normalization can reveal duplicate citations.
    validate(changeManifestSchema, manifest, 'change-manifest.json');
    if (proposal.rollback)
      patches = verifyPatches(proposal.base, child, manifest, proposal.active);
    else captureEdits(proposal.base, child, manifest.changes);
  } catch (error) {
    throw new OperationRejectedError(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
  ctx.signal.throwIfAborted();
  const candidateArtifactRef = await ctx.artifacts.putJson({
    kind: 'file-tree',
    files,
  });
  await validateCandidateEdit(
    ctx,
    proposal.parent,
    candidateArtifactRef,
    input.editConstraints,
  );
  return {
    candidateArtifactRef,
    patches,
    manifest: {
      ...manifest,
      experimentId: ctx.experimentId,
      previousManifestRef: input.previousManifestRef,
      parentMeasurementRefs: input.evidenceRefs,
      round: input.round,
      parentCandidateRef: input.parent,
    },
  };
}

export async function saveManifest(
  ctx: RuntimeContext,
  delivery: NonNullable<Awaited<ReturnType<typeof validateDelivery>>>,
  created: { candidateRef: string; diffRef: string },
): Promise<string> {
  const { manifest, patches } = delivery;
  return ctx.artifacts.putJson({
    ...manifest,
    candidateRef: created.candidateRef,
    diffRef: created.diffRef,
    ...(patches && { patchSetRef: await ctx.artifacts.putJson(patches) }),
  });
}
