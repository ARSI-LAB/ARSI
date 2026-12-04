import type { AgentEditingConfig } from './schema.js';
import {
  OperationRejectedError,
  parseFileTree,
  type OperationDefinition,
  type ProposerInput,
  type ProposerOutput,
} from '../../contracts/index.js';
import type { FileTreeFile } from '../../contracts/models/file-tree.js';
import { object, string } from '../../shared/json.js';
import {
  agentEvidencePath,
  agentInputPath,
  editEvidenceRefs,
  requestFileEdit,
  type ReadOnlyEditContext,
} from '../shared/agent-editing/index.js';
import {
  candidateEditDelivery,
  commitEdit,
} from '../shared/agent-editing/commit.js';
import { renderTaskMessage } from '../shared/agent-editing/task-message.js';
import { proposerExecutionContext } from './execution-context.js';
import { metricEvidence } from './metric-evidence.js';
import { checkProposerAgent } from './doctor.js';

export const createProposerAgent: OperationDefinition<
  ProposerInput,
  ProposerOutput,
  AgentEditingConfig
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', checkProposerAgent);
  return {
    async execute(input, context) {
      const parent = await context.readCandidate(input.parent);
      const metadata = await context.applicationMetadata();
      const refs = editEvidenceRefs(input);
      const view = config.evidenceView ?? 'execution';
      const detailed =
        view === 'training-summary'
          ? undefined
          : proposerExecutionContext(
              object(
                await context.readEvidence(refs, { format: 'files', view }),
              ),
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
      const snapshot = await requestFileEdit(
        config,
        { ...input, target: metadata.target },
        parent.artifactRef,
        context,
        await renderTaskMessage(
          context,
          config.messageTemplates,
          `Propose candidate improvements for the following objective:\n\n${input.goal}`,
          {
            goal: input.goal,
            inputPath: agentInputPath,
            evidencePath: agentEvidencePath,
            proposalLimit: input.maxCandidates ?? 1,
          },
        ),
        evidenceContext,
        config.subagents ?? [],
        candidateEditDelivery(context, parent, input.editConstraints),
      );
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
        if (item.artifactRef === parent.artifactRef) {
          if (item.reason) unchanged.push(item.reason);
          continue;
        }
        const committed = await commitEdit(
          context,
          parent.ref,
          snapshot.ref,
          index,
          item,
          input.editConstraints,
        ).catch((error: unknown) => {
          if (!(error instanceof OperationRejectedError)) throw error;
          rejected.push(`Candidate ${slot}: ${error.message}`);
        });
        if (!committed) continue;
        if (committed.status === 'no-change') {
          if (item.reason) unchanged.push(item.reason);
          continue;
        }
        const { candidateRef, diffRef } = committed;
        candidates.push({
          candidateRef,
          diffRef,
          rationale: item.reason || (await describeChanges(item.artifactRef)),
        });
      }

      if (input.maxCandidates !== undefined && candidates.length)
        return { status: 'batch', candidates };
      if (candidates[0]) return { status: 'created', ...candidates[0] };
      if (rejected.length)
        throw new OperationRejectedError(rejected.join('\n'));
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
        const beforeFiles = (parentFiles ??= new Map(
          parseFileTree(
            await context.artifacts.readJson(parent.artifactRef),
          ).files.map((file) => [file.path, file]),
        ));
        const after = new Map(
          parseFileTree(
            await context.artifacts.readJson(artifactRef),
          ).files.map((file) => [file.path, file]),
        );
        const paths = [...new Set([...beforeFiles.keys(), ...after.keys()])]
          .filter((path) => {
            const before = beforeFiles.get(path);
            const next = after.get(path);
            return (
              before?.base64 !== next?.base64 || before?.mode !== next?.mode
            );
          })
          .sort();
        if (!paths.length) return 'Updated candidate files.';
        const extra = paths.length > 5 ? ` and ${paths.length - 5} more` : '';
        return `Changed ${paths.slice(0, 5).join(', ')}${extra}.`;
      }
    },
    async dispose() {},
  };
};
