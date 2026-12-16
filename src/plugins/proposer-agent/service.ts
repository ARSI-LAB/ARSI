import type { AgentEditingConfig } from './schema.js';
import {
  OperationRejectedError,
  parseFileTree,
  type Candidate,
  type RuntimeContext,
  type OperationDefinition,
  type ProposerInput,
  type ProposerOutput,
} from '../../contracts/index.js';
import type { FileTreeFile } from '../../contracts/models/file-tree.js';
import { changedFilePaths, filesByPath } from '../../shared/file-tree-diff.js';
import { object, string } from '../../shared/json.js';
import {
  agentEvidencePath,
  agentInputPath,
  editEvidenceRefs,
  requestFileEdit,
  type ReadOnlyEditContext,
  type EditingSnapshot,
} from '../shared/agent-editing/index.js';
import {
  candidateEditDelivery,
  commitEdit,
} from '../shared/agent-editing/commit.js';
import { renderTaskMessage } from '../shared/agent-editing/task-message.js';
import { proposerExecutionContext } from './execution-context.js';
import { metricEvidence } from './metric-evidence.js';
import { requestManifestEdit } from '../shared/agent-editing/manifest/context.js';
import { saveManifest } from '../shared/agent-editing/manifest/delivery.js';
import { projectTraces } from '../shared/agent-editing/trace-search/execution-index.js';
import { checkProposerAgent } from './doctor.js';

export const createProposerAgent: OperationDefinition<
  ProposerInput,
  ProposerOutput,
  AgentEditingConfig
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', checkProposerAgent);
  return {
    async execute(input, context) {
      const options = config.editing;
      const message = await renderTaskMessage(
        context,
        config.messageTemplates,
        options?.manifest
          ? input.goal
          : `Propose candidate improvements for the following objective:\n\n${input.goal}`,
        {
          goal: input.goal,
          inputPath: agentInputPath,
          evidencePath:
            options?.manifest && options.traceSearch
              ? 'context/execution/index.jsonl'
              : agentEvidencePath,
          proposalLimit: input.maxCandidates ?? 1,
        },
      );
      const manifest = options?.manifest
        ? await requestManifestEdit(config, input, context, message)
        : undefined;
      const { parent, snapshot } =
        manifest ??
        (await requestCandidateEdit(config, input, context, message));
      const candidates: Extract<
        ProposerOutput,
        { status: 'batch' }
      >['candidates'] = [];
      const rejected: string[] = [];
      const unchanged: string[] = [];
      let parentFiles: Map<string, FileTreeFile> | undefined;
      for (const [index, item] of snapshot.items.entries()) {
        context.signal.throwIfAborted();
        const slot = String(index + 1).padStart(2, '0');
        if ('error' in item) {
          rejected.push(`Candidate ${slot}: ${item.error}`);
          continue;
        }
        // On recovery the snapshot may predate this process. Revalidate its manifest
        // before passing only the candidate subtree to the Application.
        const delivery = await manifest?.validate(
          item.artifactRef,
          context.signal,
        );
        if (delivery === null) continue;
        const committed = await commitEdit(
          context,
          parent,
          snapshot.ref,
          index,
          { artifactRef: delivery?.candidateArtifactRef ?? item.artifactRef },
          input.editConstraints,
        ).catch((error: unknown) => {
          if (!(error instanceof OperationRejectedError)) throw error;
          rejected.push(`Candidate ${slot}: ${error.message}`);
        });
        if (!committed) continue;
        if (committed.status === 'no-change') {
          if (delivery)
            throw new OperationRejectedError('Expected a changed candidate');
          if (item.reason) unchanged.push(item.reason);
          continue;
        }
        const { candidateRef, diffRef } = committed;
        candidates.push({
          candidateRef,
          diffRef,
          ...(delivery && {
            manifestRef: await saveManifest(context, delivery, committed),
          }),
          rationale: delivery
            ? delivery.manifest.changes.map((c) => c.rationale).join('\n')
            : item.reason || (await describeChanges(item.artifactRef)),
        });
      }

      if (input.maxCandidates !== undefined && candidates.length)
        return { status: 'batch', candidates };
      if (candidates[0]) return { status: 'created', ...candidates[0] };
      if (rejected.length)
        throw new OperationRejectedError(rejected.join('\n'));
      if (manifest)
        throw new OperationRejectedError('Expected a changed candidate');
      return {
        status: 'no-change',
        candidateRef: parent.ref,
        diffRef: null,
        rationale:
          snapshot.text.trim() ||
          unchanged.join('\n\n') ||
          'No candidate files changed.',
      };

      async function describeChanges(artifactRef: string): Promise<string> {
        const beforeFiles = (parentFiles ??= filesByPath(
          parseFileTree(await context.artifacts.readJson(parent.artifactRef))
            .files,
        ));
        const after = filesByPath(
          parseFileTree(await context.artifacts.readJson(artifactRef)).files,
        );
        const paths = [...changedFilePaths(beforeFiles, after)];
        if (!paths.length) return 'Updated candidate files.';
        const extra = paths.length > 5 ? ` and ${paths.length - 5} more` : '';
        return `Changed ${paths.slice(0, 5).join(', ')}${extra}.`;
      }
    },
    async dispose() {},
  };
};

async function requestCandidateEdit(
  config: AgentEditingConfig,
  input: ProposerInput,
  context: RuntimeContext,
  message: string,
): Promise<{ parent: Candidate; snapshot: EditingSnapshot }> {
  const parent = await context.readCandidate(input.parent);
  const metadata = await context.applicationMetadata();
  const refs = editEvidenceRefs(input);
  const view = config.evidenceView ?? 'execution';
  const evidenceContext = config.editing?.traceSearch
    ? await projectTraces(context, input, { scores: view === 'training', refs })
    : await standardEvidence(context, refs, view);
  const snapshot = await requestFileEdit(
    config,
    { ...input, target: metadata.target },
    parent.artifactRef,
    context,
    message,
    evidenceContext,
    config.subagents ?? [],
    candidateEditDelivery(context, parent, input.editConstraints),
  );
  return { parent, snapshot };
}

async function standardEvidence(
  context: RuntimeContext,
  refs: string[],
  view: NonNullable<AgentEditingConfig['evidenceView']>,
): Promise<ReadOnlyEditContext> {
  const detailed =
    view === 'training-summary'
      ? undefined
      : proposerExecutionContext(
          object(await context.readEvidence(refs, { format: 'files', view })),
        );
  const evidenceContext: ReadOnlyEditContext = detailed ?? {
    files: {},
    evidence: await context.readEvidence(refs, { view }),
    input: {},
  };
  if (view !== 'execution') {
    const metricPath = 'context/metrics.json';
    // File projections resolve evidence-view references to the measurements they authorize.
    const metricRefs = detailed
      ? detailed.evidence.measurements.map((m) => string(m.measurementRef))
      : refs;
    evidenceContext.files[metricPath] = JSON.stringify(
      await metricEvidence(metricRefs, context),
    );
    evidenceContext.input.metricEvidencePath = metricPath;
    evidenceContext.input.metricEvidenceInstruction =
      'Read actual metric values, units and evaluator-provided environment summaries here before researching options. Missing metrics or environment fields are unknown; resource verification does not prove flag activation.';
  }
  return evidenceContext;
}
