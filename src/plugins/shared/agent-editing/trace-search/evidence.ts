import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../../../contracts/index.js';
import { object } from '../../../../shared/json.js';

type ComponentActivity = {
  componentId: string;
  path: string;
  loaded: number;
  triggered: number;
  allow: number;
  deny: number;
  modify: number;
  completed: number;
  error_fallback: number;
  load_error: number;
  error: number;
};
type TaskAudit = {
  available: boolean;
  truncated: boolean;
  malformed: number;
  components: ComponentActivity[];
};
type ToolAttachment = { seq: number | null; callId: string };
type ExecutionFile = {
  sourceArtifactRef: string | null;
  sourcePointer: string | null;
  sourceIntegrity: string;
  sourceTruncated: boolean;
  redacted: boolean;
  inspection: 'text' | 'uninspected' | 'unavailable';
  toolResult: ToolAttachment | null;
  text: string | null;
};
export type TrainingTrace = {
  taskId: string;
  measurementRef: string;
  attemptId: string | null;
  audit: TaskAudit;
  files: Record<string, ExecutionFile>;
};
export const taskAlias = (index: number): string =>
  't' + String(index + 1).padStart(4, '0');

export function executionEvent(line: string): JsonObject {
  try {
    return object(JSON.parse(line));
  } catch {
    return {};
  }
}

export function eventData(event: JsonObject): JsonObject {
  return event.data &&
    typeof event.data === 'object' &&
    !Array.isArray(event.data)
    ? event.data
    : event;
}

export function toolAttachmentPath(event: JsonObject): string | null {
  if (event.type !== 'tool_result' && event.type !== 'tool-result') return null;
  const { resultRef } = eventData(event);
  if (typeof resultRef !== 'string') return null;
  const parts = resultRef.split('/');
  return parts.at(-2) === 'tool-outputs' && parts.at(-1)
    ? parts.slice(-2).join('/')
    : null;
}

function linkToolAttachments(files: Record<string, ExecutionFile>): void {
  const timeline = files['trajectory.jsonl']?.text;
  if (timeline?.trim()) delete files['session.jsonl'];
  const text = timeline?.trim() ? timeline : files['session.jsonl']?.text;
  if (!text) return;
  for (const line of text.split('\n')) {
    if (!line.includes('"resultRef"')) continue;
    const event = executionEvent(line);
    const path = toolAttachmentPath(event);
    const target = path && files[path];
    const { callId } = eventData(event);
    if (target && typeof callId === 'string' && callId) {
      target.toolResult = {
        callId,
        seq:
          typeof event.seq === 'number' && Number.isSafeInteger(event.seq)
            ? event.seq
            : null,
      };
    }
  }
}

function scrub(value: JsonValue): JsonValue | undefined {
  if (Array.isArray(value))
    return value.flatMap((item) => {
      const clean = scrub(item);
      return clean === undefined ? [] : [clean];
    });
  if (value === null || typeof value !== 'object') return value;
  if (
    ['thinking', 'reasoning', 'thinking_delta', 'reasoning_delta'].includes(
      String(value.type),
    )
  )
    return undefined;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]) => {
      if (
        [
          'reasoning',
          'thinking',
          'reasoning_content',
          'thinkingSignature',
        ].includes(key)
      )
        return [];
      const clean = scrub(child);
      return clean === undefined ? [] : [[key, clean]];
    }),
  );
}

function trajectory(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.trim()) return '';
      try {
        const event = scrub(JSON.parse(line));
        return event === undefined ? '' : JSON.stringify(event);
      } catch {
        return '';
      }
    })
    .join('\n');
}

function addAudit(audit: TaskAudit, text: string): void {
  audit.available = true;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let value: JsonObject;
    try {
      value = object(JSON.parse(line));
    } catch {
      audit.malformed++;
      continue;
    }
    if (value.event === 'audit_truncated') {
      audit.truncated = true;
      continue;
    }
    if (
      typeof value.componentId !== 'string' ||
      typeof value.event !== 'string'
    ) {
      audit.malformed++;
      continue;
    }
    let component = audit.components.find(
      (c) => c.componentId === value.componentId,
    );
    if (!component) {
      component = {
        componentId: value.componentId,
        path: typeof value.path === 'string' ? value.path : '',
        loaded: 0,
        triggered: 0,
        allow: 0,
        deny: 0,
        modify: 0,
        completed: 0,
        load_error: 0,
        error_fallback: 0,
        error: 0,
      };
      audit.components.push(component);
    }
    switch (value.event) {
      case 'loaded':
      case 'triggered':
      case 'allow':
      case 'deny':
      case 'modify':
      case 'completed':
      case 'load_error':
      case 'error':
        component[value.event]++;
        break;
      case 'error_fallback_allow':
        component.error_fallback++;
        break;
    }
  }
}

function capture(
  trace: TrainingTrace,
  entry: JsonObject,
  entryIndex: number,
  projected: JsonObject,
  files: JsonObject,
): void {
  const source = object(projected.source ?? {});
  const original = typeof source.path === 'string' ? source.path : null;
  const value =
    typeof projected.path === 'string' ? files[projected.path] : null;
  const text = typeof value === 'string' ? value : null;
  const isAudit = original === 'runtime-events.jsonl';
  const integrity =
    typeof entry.integrity === 'string' ? entry.integrity : 'unknown';
  const sourceTruncated =
    projected.truncated === true || integrity === 'partial';
  if (isAudit && text !== null) {
    addAudit(trace.audit, text);
    trace.audit.truncated ||= sourceTruncated;
  }
  if (
    entry.kind === 'trajectory' &&
    original !== null &&
    original !== 'trajectory.jsonl' &&
    original !== 'session.jsonl' &&
    !isAudit &&
    !original.startsWith('tool-outputs/')
  )
    return;
  // The evaluator adapter projects the public task-input as a scalar trajectory record.
  const path =
    entry.kind === 'trajectory' && original === null && source.pointer === ''
      ? 'instruction.md'
      : entry.kind === 'delivery'
        ? 'delivery/' + (original ?? 'record-' + (entryIndex + 1) + '.txt')
        : (original ??
          (entry.kind === 'final-text'
            ? 'final-text.txt'
            : 'record-' + (entryIndex + 1) + '.txt'));
  trace.files[path] = {
    text:
      text !== null && original?.endsWith('.jsonl') ? trajectory(text) : text,
    sourceArtifactRef:
      typeof source.artifactRef === 'string'
        ? source.artifactRef
        : typeof entry.artifactRef === 'string'
          ? entry.artifactRef
          : null,
    sourcePointer: typeof source.pointer === 'string' ? source.pointer : null,
    sourceIntegrity: integrity,
    sourceTruncated: isAudit && trace.audit.truncated ? true : sourceTruncated,
    redacted: projected.redacted === true,
    inspection:
      text !== null
        ? 'text'
        : projected.inspection === 'uninspected'
          ? 'uninspected'
          : 'unavailable',
    toolResult: null,
  };
}

/** Read the authorized execution view of each training Measurement. */
export async function trainingTraces(
  ctx: RuntimeContext,
  refs: string[],
  taskIds: string[],
): Promise<TrainingTrace[]> {
  const result: TrainingTrace[] = [];
  for (const ref of refs) {
    ctx.signal.throwIfAborted();
    const full = object(
      await ctx.readEvidence([ref], { view: 'execution', format: 'files' }),
    );
    const files = object(full.files);
    if (!Array.isArray(full.measurements) || full.measurements.length !== 1)
      throw new Error('Expected one projected measurement');
    const measurement = object(full.measurements[0]);
    if (
      measurement.measurementRef !== ref ||
      !Array.isArray(measurement.entries)
    )
      throw new Error('Invalid measurement projection');
    // Keep task order deterministic even when an attempt has no trace.
    const tasks = new Map<string, Map<string | null, TrainingTrace>>();
    for (const id of taskIds) tasks.set(id, new Map());
    function attempt(taskId: string, id: string | null): TrainingTrace {
      const attempts = tasks.get(taskId)!;
      const previous = attempts.get(id);
      if (previous) return previous;
      const trace: TrainingTrace = {
        taskId,
        measurementRef: ref,
        attemptId: id,
        files: {},
        audit: {
          available: false,
          truncated: false,
          malformed: 0,
          components: [],
        },
      };
      attempts.set(id, trace);
      return trace;
    }
    for (const [index, raw] of measurement.entries.entries()) {
      const entry = object(raw);
      const taskId = entry.itemId;
      if (typeof taskId !== 'string') continue;
      if (!tasks.has(taskId)) {
        if (taskIds.length) continue;
        tasks.set(taskId, new Map());
      }
      if (
        !['trajectory', 'final-text', 'delivery'].includes(
          String(entry.kind),
        ) ||
        !Array.isArray(entry.files)
      )
        continue;
      const trace = attempt(
        taskId,
        typeof entry.attemptId === 'string' ? entry.attemptId : null,
      );
      if (!entry.files.length && entry.kind !== 'trajectory')
        capture(trace, entry, index, {}, files);
      for (const file of entry.files)
        capture(trace, entry, index, object(file), files);
    }
    for (const [taskId, attempts] of tasks) {
      if (!attempts.size) attempt(taskId, null);
      for (const trace of attempts.values()) {
        linkToolAttachments(trace.files);
        result.push(trace);
      }
    }
  }
  return result;
}
