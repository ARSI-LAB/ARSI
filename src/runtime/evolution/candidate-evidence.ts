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
  FileTreeFile,
  JsonObject,
  RuntimeContext,
} from '../../contracts/index.js';
import { parseFileTree } from '../../contracts/index.js';
import { diffIndices } from 'node-diff3';
import { canonical, object, string } from '../../shared/json.js';
import { secretValues, redactText } from '../../shared/secrets.js';
import { excerpt } from '../../shared/excerpt.js';
import type { EvidenceCall } from '../../contracts/models/summary-evidence.js';
import { evidenceReadLimit } from '../services/facts/evidence.js';
import { ArtifactSizeError } from '../storage/index.js';

const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
/** Keep distant edits separate. Bound the LCS work for very large or repetitive inputs. */
function patch(
  path: string,
  before: string | null,
  after: string | null,
): string {
  if (before === after) return '';
  const a = lines(before ?? ''),
    b = lines(after ?? '');
  if (!a.length && !b.length) return '';
  let prefix = 0,
    suffix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix])
    prefix++;
  while (
    suffix < Math.min(a.length, b.length) - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  const left = a.length - prefix - suffix,
    right = b.length - prefix - suffix;
  const changes =
    left * right <= 4_000_000 && left && right
      ? diffIndices(
          a.slice(prefix, a.length - suffix),
          b.slice(prefix, b.length - suffix),
        ).map(({ buffer1: [i, n], buffer2: [j, m] }) => ({
          i: i + prefix,
          j: j + prefix,
          n,
          m,
        }))
      : [{ i: prefix, j: prefix, n: left, m: right }];
  const render = (mark: string, value: string): string =>
    mark +
    value +
    (value.endsWith('\n') ? '' : '\n\\ No newline at end of file\n');
  const header = (name: string): string =>
    /[\t\n"\\ ]/.test(name) ? JSON.stringify(name) : name;
  let result = `--- ${before === null ? '/dev/null' : header('a/' + path)}\n+++ ${after === null ? '/dev/null' : header('b/' + path)}\n`;
  const range = (start: number, end: number) =>
    `${start === end ? start : start + 1},${end - start}`;
  for (let k = 0; k < changes.length; ) {
    const start = changes[k]!;
    let last = k;
    while (
      last + 1 < changes.length &&
      changes[last + 1]!.i - changes[last]!.i - changes[last]!.n <= 6
    )
      last++;
    const stop = changes[last]!;
    const x = Math.max(0, start.i - 3),
      y = Math.max(0, start.j - 3);
    const endA = Math.min(a.length, stop.i + stop.n + 3),
      endB = Math.min(b.length, stop.j + stop.m + 3);
    result += `@@ -${range(x, endA)} +${range(y, endB)} @@\n`;
    let pos = x;
    for (; k <= last; k++) {
      const { i, j, n, m } = changes[k]!;
      while (pos < i) result += render(' ', a[pos++]!);
      for (const line of a.slice(i, i + n)) result += render('-', line);
      for (const line of b.slice(j, j + m)) result += render('+', line);
      pos = i + n;
    }
    while (pos < endA) result += render(' ', a[pos++]!);
  }
  return result;
}

type Snapshot = { candidate: Candidate; files: Map<string, FileTreeFile> };

export function textFile(file: FileTreeFile): string | null {
  const bytes = Buffer.from(file.base64, 'base64');
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function diffTrees(
  before: Snapshot,
  after: Snapshot,
  files?: string[],
): string {
  let result = '';
  for (const path of [
    ...new Set([...before.files.keys(), ...after.files.keys()]),
  ].sort()) {
    const a = before.files.get(path);
    const b = after.files.get(path);
    if (a?.base64 === b?.base64 && a?.mode === b?.mode) continue;
    files?.push(path);
    result += `diff --git ${JSON.stringify('a/' + path)} ${JSON.stringify('b/' + path)}\n`;
    const mode = (file: FileTreeFile) =>
      `100${(file.mode & 0o777).toString(8).padStart(3, '0')}`;
    if (a && b && a.mode !== b.mode)
      result += `old mode ${mode(a)}\nnew mode ${mode(b)}\n`;
    else if (!a && b) result += `new file mode ${mode(b)}\n`;
    else if (a && !b) result += `deleted file mode ${mode(a)}\n`;
    const aText = a ? textFile(a) : null;
    const bText = b ? textFile(b) : null;
    result +=
      (a && aText === null) || (b && bText === null)
        ? `Binary file changed: ${JSON.stringify(path)}\n`
        : patch(path, aText, bText);
  }
  return result;
}

async function artifactDecision(
  context: RuntimeContext,
  call: EvidenceCall,
  secrets: string[],
  withholdReason: boolean,
): Promise<JsonObject> {
  const ref = string(call.output.decisionRef);
  const decision = object(await context.artifacts.readJson(ref));
  if (
    decision.kind !== 'artifact-decision' ||
    !Array.isArray(decision.candidates) ||
    !Number.isSafeInteger(decision.selectedIndex) ||
    !Array.isArray(call.input.candidates)
  )
    throw new Error('Invalid artifact selection decision');
  const source = call.input.candidates;
  const used = new Set<number>();
  const candidates = decision.candidates.map((raw) => {
    const candidate = object(raw);
    const index = candidate.originalIndex;
    if (
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= source.length ||
      used.has(index)
    )
      throw new Error('Invalid artifact selection candidate index');
    used.add(index);
    const supplied = object(source[index]);
    if (
      supplied.candidateRef !== candidate.candidateRef ||
      supplied.measurementRef !== candidate.measurementRef
    )
      throw new Error(
        'Artifact selection does not match the observed candidates',
      );
    return {
      candidateRef: string(candidate.candidateRef),
      measurementRef: string(candidate.measurementRef),
    };
  });
  const chosen = candidates[Number(decision.selectedIndex)];
  if (
    used.size !== source.length ||
    !chosen ||
    chosen.candidateRef !== call.output.candidateRef ||
    chosen.measurementRef !== call.output.measurementRef
  )
    throw new Error('Artifact selection does not match the observed result');
  return {
    callId: call.record.callId!,
    decisionRef: ref,
    selectedCandidateRef: chosen.candidateRef,
    selectedMeasurementRef: chosen.measurementRef,
    candidates,
    selectionReason: withholdReason
      ? null
      : redactText(string(decision.reason), secrets),
  };
}

type CandidateEvidence =
  | Snapshot
  | { candidate: Candidate; omission: JsonObject };
export function candidateReader(
  context: RuntimeContext,
  budget: { remaining: number },
): (ref: string) => Promise<CandidateEvidence> {
  const snapshots = new Map<string, CandidateEvidence>();
  async function snapshot(ref: string): Promise<CandidateEvidence> {
    const cached = snapshots.get(ref);
    if (cached) return cached;
    const candidate = await context.readCandidate(ref);
    if (
      candidate.experimentId !== context.experimentId ||
      candidate.ref !== ref
    )
      throw new Error('Observed candidate belongs to another experiment');
    let artifact;
    try {
      artifact = await context.artifacts.readJson(
        candidate.artifactRef,
        Math.max(0, budget.remaining),
      );
    } catch (error) {
      if (!(error instanceof ArtifactSizeError)) throw error;
      const value = {
        candidate,
        omission: {
          candidateRef: ref,
          artifactRef: candidate.artifactRef,
          omitted: 'candidate archive exceeds evidence read limit',
        },
      };
      snapshots.set(ref, value);
      return value;
    }
    const files =
      artifact &&
      typeof artifact === 'object' &&
      !Array.isArray(artifact) &&
      artifact.kind === 'file-tree'
        ? parseFileTree(artifact).files
        : [
            {
              path: 'candidate.json',
              mode: 0o644,
              base64: Buffer.from(canonical(artifact)).toString('base64'),
            },
          ];
    // Charge the normalized snapshot retained by this reader, including file
    // metadata, without serializing a second copy of the encoded contents.
    for (const { base64, path, mode } of files)
      budget.remaining -=
        base64.length +
        Buffer.byteLength(canonical({ base64: '', path, mode })) +
        1;
    const value = {
      candidate,
      files: new Map(files.map((file) => [file.path, file])),
    };
    snapshots.set(ref, value);
    return value;
  }

  return snapshot;
}

/** Compare the published candidate and its real parent, independent of the plugin's proposed diff. */
export async function candidatePatch(
  context: RuntimeContext,
  ref: string,
  budget = { remaining: evidenceReadLimit },
  files?: string[],
): Promise<string | JsonObject | undefined> {
  const read = candidateReader(context, budget);
  const after = await read(ref);
  if ('omission' in after) return after.omission;
  const parent = after.candidate.parentRef;
  if (!parent) return undefined;
  const before = await read(parent);
  return 'omission' in before
    ? before.omission
    : diffTrees(before, after, files);
}

/** Project only candidates referenced by selected calls and their explicit diff anchors. */
export async function projectCandidateEvidence(
  context: RuntimeContext,
  selected: readonly EvidenceCall[],
  includeBaseline: boolean,
  store: (path: string, content: string) => void,
  withheldSelections: ReadonlySet<string> = new Set(),
  maxBytes = evidenceReadLimit,
): Promise<void> {
  const refs = new Set<string>();
  const evaluations: JsonObject[] = [];
  const selections: JsonObject[] = [];
  const secrets = secretValues();
  for (const call of selected) {
    for (const ref of [
      call.input.parent,
      call.input.candidateRef,
      call.output.candidateRef,
    ])
      if (typeof ref === 'string') refs.add(ref);
    if (Array.isArray(call.output.candidates))
      for (const candidate of call.output.candidates) {
        const ref = object(candidate).candidateRef;
        if (typeof ref === 'string') refs.add(ref);
      }
    if (
      typeof call.input.candidateRef === 'string' &&
      typeof call.output.measurementRef === 'string'
    ) {
      const measurement = await context.readMeasurement(
        call.output.measurementRef,
      );
      if (
        measurement.experimentId !== context.experimentId ||
        measurement.candidateRef !== call.input.candidateRef
      )
        throw new Error(
          'Observed measurement does not belong to the candidate',
        );
      evaluations.push({
        bindingId: call.record.bindingId!,
        stepPath: call.record.path!,
        candidateRef: call.input.candidateRef,
        measurementRef: call.output.measurementRef,
      });
    }
    if (call.record.pluginId === 'selector.artifact' && call.output.decisionRef)
      selections.push(
        await artifactDecision(
          context,
          call,
          secrets,
          withheldSelections.has(string(call.record.callId)),
        ),
      );
  }
  const baseline =
    refs.size && includeBaseline
      ? (await context.applicationMetadata()).initialCandidateRef
      : null;
  if (typeof baseline === 'string') refs.add(baseline);
  const snapshot = candidateReader(context, {
    remaining: Math.min(evidenceReadLimit, maxBytes),
  });
  const candidates: JsonObject[] = [];
  let difference = 0;
  const inlineLimit = Math.max(512, Math.floor(24000 / Math.max(1, refs.size)));
  for (const ref of refs) {
    context.signal.throwIfAborted();
    const current = await snapshot(ref);
    const { artifactRef, parentRef } = current.candidate;
    const diffs: JsonObject[] = [];
    if ('omission' in current) {
      candidates.push({ ...current.omission, parentRef, diffs });
      continue;
    }
    for (const against of new Set([parentRef, baseline])) {
      if (typeof against !== 'string' || against === ref) continue;
      const previous = await snapshot(against);
      if ('omission' in previous) {
        diffs.push({ against, ...previous.omission });
        continue;
      }
      const delta = redactText(diffTrees(previous, current), secrets);
      const path =
        Buffer.byteLength(delta) > inlineLimit
          ? `context/evolution/diffs/${difference++}.diff`
          : null;
      if (path) store(path, delta);
      diffs.push({ against, path, preview: excerpt(delta, inlineLimit) });
    }
    candidates.push({ candidateRef: ref, artifactRef, parentRef, diffs });
  }
  store(
    'context/evolution/comparisons.json',
    canonical({ candidates, evaluations, selections }),
  );
}
