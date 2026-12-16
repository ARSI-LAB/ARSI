import { readFile } from 'node:fs/promises';
import {
  OperationRejectedError,
  type EditCitation,
  type JsonObject,
  type RuntimeContext,
} from '../../../../contracts/index.js';
import {
  taskAlias,
  eventData,
  executionEvent,
  trainingTraces,
  type TrainingTrace,
} from './evidence.js';
import {
  trainingFiles,
  trainingResults,
  trainingRows,
  readCandidateMeasurements,
  type SplitResult,
} from './training.js';
import { projectJson } from '../project.js';

export type ExecutionSet = {
  round: number;
  refs: string[];
  traces: TrainingTrace[];
};

export async function executions(
  ctx: RuntimeContext,
  refs: string[],
  ids: string[],
  round: number,
): Promise<ExecutionSet> {
  return {
    round,
    refs,
    traces: await trainingTraces(ctx, refs, ids),
  };
}

const ordinal = (n: number) => String(n).padStart(4, '0');

// Use the same host-side mapping for projection and local file aliases in citations.
function* sourceLocations(trace: TrainingTrace) {
  const used = new Set<string>();
  let index = 0;
  for (const [path, source] of Object.entries(trace.files)) {
    index++;
    const timeline = path === 'trajectory.jsonl' || path === 'session.jsonl';
    const attachment = path.startsWith('tool-outputs/');
    const readable =
      source.inspection === 'text' &&
      source.text !== null &&
      (!attachment || !!source.toolResult);
    // Never join recorded paths into a workspace path.
    let file: string | null = null;
    if (readable) {
      const n = ordinal(index);
      if (
        timeline ||
        path === 'runtime-events.jsonl' ||
        path === 'instruction.md'
      )
        file = path;
      else if (path === 'final-text.txt') file = 'final-answer.md';
      else if (attachment) {
        const seq = source.toolResult?.seq;
        const id =
          seq != null && seq >= 0 ? String(seq).padStart(6, '0') : 'file-' + n;
        file = 'tool-outputs/' + id + '.txt';
        if (used.has(file)) file = 'tool-outputs/' + id + '-' + n + '.txt';
      } else
        file =
          (path.startsWith('delivery/') ? 'deliverables/' : 'records/') +
          n +
          '.txt';
      used.add(file);
    }
    yield { path, source, file, timeline };
  }
}

function attemptFiles(
  trace: TrainingTrace,
  dir: string,
  files: Record<string, string>,
) {
  const catalog: JsonObject[] = [],
    truncatedInputs: JsonObject[] = [];
  for (const { path, source, file, timeline } of sourceLocations(trace)) {
    if (file && source.text !== null) {
      files[dir + '/' + file] = source.text;
      if (timeline) {
        for (const [i, line] of source.text.split('\n').entries()) {
          if (!line.includes('"truncated"')) continue;
          const event = executionEvent(line),
            data = eventData(event);
          if (
            (event.type === 'tool_call' || event.type === 'tool-call') &&
            data.truncated === true
          )
            truncatedInputs.push({
              path,
              line: i + 1,
              seq: event.seq ?? null,
              callId: data.callId ?? null,
            });
        }
      }
    }
    catalog.push({
      path,
      file,
      toolResult: source.toolResult,
      inspection: source.inspection,
      truncated: source.sourceTruncated,
      redacted: source.redacted,
      integrity: source.sourceIntegrity,
    });
  }
  files[dir + '/sources.json'] = projectJson({
    catalog,
    truncatedInputs,
    activity: trace.audit,
  });
}

// One locator per attempt. Keep outcomes and inferred diagnostics out of the index.
export function executionFiles(
  set: ExecutionSet,
  root = 'context/execution',
  earlier: Iterable<ExecutionSet> = [],
): Record<string, string> {
  const files: Record<string, string> = {};
  const prior = [...earlier];
  const ids = [
    ...new Set([set, ...prior].flatMap((s) => s.traces.map((t) => t.taskId))),
  ];
  const rows: string[] = [];
  for (const { traces, refs, round } of [...prior, set]) {
    const counts = new Map<string, number>();
    for (const trace of traces) {
      const { taskId, attemptId } = trace;
      const rollout = refs.indexOf(trace.measurementRef) + 1;
      const task = ids.indexOf(taskId) + 1;
      if (!task || !rollout)
        throw new Error('Unrecognized training task or rollout');
      const base =
        root +
        '/' +
        taskAlias(task - 1) +
        '/H' +
        round +
        '/r' +
        ordinal(rollout);
      const attempt = (counts.get(base) ?? 0) + 1;
      counts.set(base, attempt);
      const dir = base + '/a' + ordinal(attempt);
      attemptFiles(trace, dir, files);
      rows.push(JSON.stringify({ taskId, round, rollout, attemptId, dir }));
    }
  }
  files[root + '/index.jsonl'] = rows.join('\n') + '\n';
  return files;
}

/** Resolve against the original host projection, never the editable workspace. */
export function verifyCitation(set: ExecutionSet, cite: EditCitation) {
  if (cite.round !== undefined && cite.round !== set.round)
    throw new OperationRejectedError(
      'Citation round does not match the requested execution',
    );
  const ref = set.refs[cite.rollout - 1];
  if (!ref) throw new OperationRejectedError('Unknown rollout ' + cite.rollout);
  const tasks = set.traces.filter(
    (t) => t.taskId === cite.taskId && t.measurementRef === ref,
  );
  if (!tasks.length)
    throw new OperationRejectedError(
      'Unknown taskId ' + cite.taskId + ' for rollout ' + cite.rollout,
    );
  const matches = tasks.filter(
    (t) => cite.attemptId === null || t.attemptId === cite.attemptId,
  );
  const trace = matches[0];
  if (matches.length !== 1 || !trace)
    throw new OperationRejectedError(
      'Expected one attemptId for ' +
        cite.taskId +
        ' at rollout ' +
        cite.rollout +
        ', matched ' +
        matches.length +
        '. Use trace.mjs cite with --attempt.',
    );
  if (cite.endLine < cite.startLine)
    throw new OperationRejectedError('endLine must be at least startLine');
  const matchesPath = [...sourceLocations(trace)].filter(
    (entry) => entry.path === cite.path || entry.file === cite.path,
  );
  const location = matchesPath[0];
  if (
    matchesPath.length !== 1 ||
    !location?.file ||
    location.source.text === null
  )
    throw new OperationRejectedError(
      'Unknown, ambiguous or unavailable execution source: ' + cite.path,
    );
  const { path, source: file } = location;
  const lines = location.source.text.split('\n');
  if (cite.startLine < 1 || cite.endLine > lines.length)
    throw new OperationRejectedError(
      'Citation refers to missing or unavailable lines',
    );
  const range = lines.slice(cite.startLine - 1, cite.endLine);
  const start = range.join('\n').indexOf(cite.quote);
  if (
    start < 0 ||
    start >= range[0]!.length ||
    cite.quote.split('\n').length !== range.length
  )
    throw new OperationRejectedError(
      'Quote must match the original lines exactly',
    );
  const event = file.toolResult ? {} : executionEvent(range[0]!);
  const data = eventData(event);
  const callId =
    file.toolResult?.callId ??
    (typeof data.callId === 'string' ? data.callId : null);
  if (cite.callId !== undefined && cite.callId !== callId)
    throw new OperationRejectedError(
      'Citation callId does not match the event',
    );
  return {
    taskId: trace.taskId,
    path,
    attemptId: trace.attemptId,
    callId,
    seq: file.toolResult?.seq ?? event.seq ?? null,
    sourceArtifactRef: file.sourceArtifactRef,
    sourcePointer: file.sourcePointer,
  };
}

export async function projectTraces(
  ctx: RuntimeContext,
  input: { parent: string; evidenceRefs: string[] },
  options: {
    scores: boolean;
    refs?: string[];
    taskIds?: string[];
    past?: {
      candidateRef: string;
      refs: string[];
      targets: ReadonlySet<string>;
    }[];
  },
): Promise<{
  set: ExecutionSet;
  earlier: Map<number, ExecutionSet>;
  taskIds: string[];
  files: Record<string, string>;
  evidence: JsonObject;
  input: JsonObject;
}> {
  const {
    scores,
    refs = input.evidenceRefs,
    taskIds = [],
    past = [],
  } = options;
  const round = past.length;
  const set = await executions(ctx, refs, taskIds, round);
  const ids = taskIds.length
    ? taskIds
    : [...new Set(set.traces.map((t) => t.taskId))];
  const earlier = new Map<number, ExecutionSet>();
  const training: SplitResult[] = [];
  const k = input.evidenceRefs.length;
  for (const [i, prior] of past.entries()) {
    const measurements = await readCandidateMeasurements(
      ctx,
      prior.candidateRef,
      prior.refs,
    );
    earlier.set(i, await executions(ctx, prior.refs, ids, i));
    if (scores && k && ids.length)
      training.push(await trainingResults(ctx, measurements, ids, k));
  }
  if (scores && k && ids.length) {
    const measurements = await readCandidateMeasurements(
      ctx,
      input.parent,
      input.evidenceRefs,
    );
    training.push(await trainingResults(ctx, measurements, ids, k));
  }
  // A trace-only policy has no record of which tasks past edits targeted.
  const rows =
    options.past !== undefined && training.length
      ? trainingRows(
          training.map((s) => s.scores),
          past.map((p) => p.targets),
          k,
        )
      : [];
  return {
    set,
    earlier,
    taskIds: ids,
    files: {
      ...executionFiles(set, 'context/execution', earlier.values()),
      'tools/trace.mjs': await readFile(
        new URL('./trace.mjs', import.meta.url),
        'utf8',
      ),
      ...(training.length ? trainingFiles(rows, round, training) : {}),
    },
    evidence: {
      view: scores ? 'training' : 'execution',
      index: 'context/execution/index.jsonl',
      round,
      ...(training.length ? { training: 'context/training.json' } : {}),
    },
    input: {
      readOnlyContext:
        'Run node tools/trace.mjs help to inspect authorized executions and source lines.',
    },
  };
}
