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

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  AisbenchObservation,
  AisbenchSection,
  NativeDataTable,
} from '../../contracts/aisbench-observation.js';
import type { ArtifactStore, JsonObject } from '../../contracts/index.js';
import { canonical, object } from '../../shared/json.js';
import { requestTimings } from './aisbench-timeline.js';
import { safeId, type FileArtifacts } from '../storage/index.js';
import {
  storedMembers,
  type FileTreeMember,
} from '../storage/file-tree-index.js';

export type ReportArtifacts = Pick<ArtifactStore, 'readJson'> &
  Partial<Pick<FileArtifacts, 'scanFileTree' | 'readFileTreeMember'>>;

const emptyTable = (): NativeDataTable => ({ columns: [], rows: [] });
const numberText = (value: unknown): string =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
function quantity(value: unknown): string {
  if (typeof value !== 'string') return numberText(value);
  return /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?(?:\s+[\w/%.-]+)?$/i.test(value.trim())
    ? value.trim()
    : '';
}
const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

// All paths are derived from the owned call, immutable run ID and file manifest.
// Never follow an absolute output directory recorded on the originating machine.
async function readFileAt(
  path: string,
  maxBytes: number,
  budget: { bytes: number },
  digest?: string,
): Promise<string> {
  if ((await realpath(path)) !== path) throw new Error('Linked report file');
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Unsupported report file');
    limit(stat.size, maxBytes);
    if (stat.size > budget.bytes) throw new ReadBudgetExceeded();
    budget.bytes -= stat.size;
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (!bytesRead) throw new Error('Report changed during read');
      offset += bytesRead;
    }
    if (digest && createHash('sha256').update(bytes).digest('hex') !== digest)
      throw new Error('Report checksum mismatch');
    return bytes.toString('utf8');
  } finally {
    await file.close();
  }
}

async function directories(path: string): Promise<string[]> {
  try {
    if ((await realpath(path)) !== path) return [];
    return (await readdir(path, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

function distribution(csv: string): NativeDataTable {
  // AISBench's statistics table contains unquoted metric names, stage and numeric quantities.
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const columns = header!
    .replace(/^\uFEFF/, '')
    .split(',')
    .map((s) => s.trim());
  if (
    columns[0] !== 'Performance Parameters' ||
    columns[1] !== 'Stage' ||
    !columns.slice(2).every((s) => /^(Average|Min|Max|Median|P\d+|N)$/.test(s))
  )
    throw new Error('Unrecognized distribution columns');
  limit(columns.length, 64);
  limit(lines.length, 512);
  return {
    columns,
    rows: lines.filter(Boolean).map((line) => {
      const cells = line.split(',').map((s) => s.trim());
      if (cells.length !== columns.length)
        throw new Error('Invalid distribution row');
      return [cells[0]!, cells[1]!, ...cells.slice(2).map(quantity)];
    }),
  };
}

function requestRows(text: string): NativeDataTable {
  const lines = boundedLines(text);
  return {
    columns: ['Request ID', 'Outcome', 'Input tokens', 'Output tokens'],
    rows: lines.map((line) => {
      const row = object(JSON.parse(line));
      return [
        numberText(row.id) || (typeof row.id === 'string' ? row.id : ''),
        row.success === true
          ? 'Succeeded'
          : row.success === false
            ? 'Failed'
            : 'Unknown',
        numberText(row.input_tokens),
        numberText(row.output_tokens),
      ];
    }),
  };
}

function engineWindow(text: string, report: AisbenchObservation): void {
  const data = object(JSON.parse(text));
  report.engineStatus = typeof data.status === 'string' ? data.status : '';
  const stats = object(data.window ?? {});
  const endpoints = new Map(
    (Array.isArray(data.series) ? data.series : []).map((raw) => {
      const row = object(raw);
      return [row.series, row] as const;
    }),
  );
  const names = new Set([
    ...Object.keys(stats),
    ...[...endpoints.keys()].filter(
      (name): name is string => typeof name === 'string',
    ),
  ]);
  limit(names.size, 128);
  report.engine = {
    columns: ['Series', 'Before', 'After', 'Mean', 'Peak', 'Samples'],
    rows: [...names].map((name) => {
      const row = object(stats[name] ?? {}),
        ends = endpoints.get(name);
      return [
        name,
        ...[ends?.before, ends?.after, row.mean, row.peak, row.samples].map(
          numberText,
        ),
      ];
    }),
  };
}
function engineSeries(text: string): NativeDataTable {
  const records = boundedLines(text).map((line) => object(JSON.parse(line)));
  const columns = [
    ...new Set(records.flatMap((row) => Object.keys(object(row.values ?? {})))),
  ];
  limit(columns.length, 128);
  limit(records.length * (columns.length + 1), 65536);
  return {
    columns: ['Unix time (s)', ...columns],
    rows: records.map((row) => {
      const values = object(row.values ?? {});
      return [
        numberText(row.time),
        ...columns.map((name) => numberText(values[name])),
      ];
    }),
  };
}

const MiB = 1024 * 1024;
class EvidenceError extends Error {}
class DisplayLimit extends Error {
  constructor() {
    super('Dashboard display limit exceeded');
  }
}
class ReadBudgetExceeded extends DisplayLimit {}
function isDisplayLimit(error: unknown): boolean {
  return (
    error instanceof DisplayLimit ||
    (error instanceof Error && error.message.includes('size limit'))
  );
}
function limit(count: number, maximum: number): void {
  if (count > maximum) throw new DisplayLimit();
}
function boundedLines(text: string): string[] {
  const lines = text.trim().split(/\r?\n/, 4097);
  limit(lines.length, 4096);
  return lines.filter(Boolean);
}
function emptyReport(
  measurementRef: string,
  workload: string,
): AisbenchObservation {
  return {
    measurementRef,
    workload,
    report: '',
    totals: {},
    distribution: emptyTable(),
    requests: emptyTable(),
    timings: [],
    engine: emptyTable(),
    samples: emptyTable(),
    engineStatus: '',
    notes: [],
  };
}
const suffixes = {
  totals: '.json',
  distribution: '.csv',
  timings: '_plot.html',
  requests: '_details.jsonl',
};
interface ReportFiles {
  paths: Iterable<string>;
  read(path: string, maxBytes: number): Promise<string>;
  source: 'archive' | 'local';
  note?: string;
}

async function archivedFiles(
  artifacts: ReportArtifacts,
  ref: string,
  indexRef: string | undefined,
  budget: { bytes: number; scanBytes: number },
): Promise<ReportFiles> {
  if (artifacts.readFileTreeMember && artifacts.scanFileTree) {
    let members: FileTreeMember[] | undefined;
    if (indexRef) {
      try {
        members = storedMembers(
          await artifacts.readJson(indexRef, 1024 * 1024),
          ref,
        );
      } catch {
        /* A missing companion can be rebuilt from the verified tree. */
      }
    }
    if (!members) {
      members = await artifacts.scanFileTree(ref, (bytes) => {
        limit(bytes, budget.scanBytes);
        budget.scanBytes -= bytes;
      });
    }
    const byPath = new Map(
      members.map((member) => ['performance/' + member.path, member]),
    );
    const read = artifacts.readFileTreeMember.bind(artifacts);
    return {
      source: 'archive',
      paths: byPath.keys(),
      async read(path, maxBytes) {
        const member = byPath.get(path)!;
        const allowed = Math.min(budget.bytes, maxBytes);
        limit(member.length, 4 * Math.ceil(allowed / 3));
        const bytes = await read(ref, member, allowed);
        budget.bytes -= bytes.length;
        return bytes.toString('utf8');
      },
    };
  }
  // Stores exposing only the JSON API can still serve bounded trees.
  const tree = object(
    await artifacts.readJson(ref, Math.min(16 * MiB, budget.bytes)),
  );
  if (tree.kind !== 'file-tree' || !Array.isArray(tree.files))
    throw new Error('Invalid performance archive');
  limit(tree.files.length, 4096);
  const files = new Map<string, string>();
  for (const raw of tree.files) {
    const f = object(raw);
    if (typeof f.path !== 'string' || typeof f.base64 !== 'string')
      throw new Error('Invalid archive entry');
    budget.bytes -= Buffer.byteLength(f.base64) + Buffer.byteLength(f.path);
    files.set('performance/' + f.path, f.base64);
  }
  return {
    source: 'archive',
    paths: files.keys(),
    async read(path, maxBytes) {
      const encoded = files.get(path)!;
      limit(encoded.length, 4 * Math.ceil(maxBytes / 3));
      return Buffer.from(encoded, 'base64').toString('utf8');
    },
  };
}

async function localFiles(
  roots: string[],
  point: string,
  record: JsonObject,
  budget: { bytes: number },
): Promise<ReportFiles> {
  const matched: string[] = [];
  let unreadable = 0;
  for (const root of roots) {
    const dir = join(root, point);
    try {
      const identity = object(
        JSON.parse(
          await readFileAt(join(dir, 'measurement.json'), MiB, budget),
        ),
      );
      const key = object(identity.key),
        saved = object(record.key);
      if (
        key.runId === saved.runId &&
        key.taskId === saved.taskId &&
        key.attemptId === saved.attemptId &&
        (!Object.hasOwn(identity, 'record') ||
          canonical(identity.record) === canonical(record))
      )
        matched.push(dir);
    } catch (error) {
      if (error instanceof ReadBudgetExceeded) throw error;
      if (!isMissing(error)) unreadable++;
    }
  }
  if (!matched.length && unreadable)
    throw new EvidenceError('Cannot verify the saved point identity');
  if (matched.length !== 1)
    throw new EvidenceError(
      'No unique local copy matches the recorded run, task and attempt',
    );
  const dir = matched[0]!;
  const manifest = object(
    JSON.parse(await readFileAt(join(dir, 'files.json'), MiB, budget)),
  );
  if (!Array.isArray(manifest.files))
    throw new EvidenceError('Invalid manifest');
  limit(manifest.files.length, 4096);
  const files = new Map<string, string>();
  for (const raw of manifest.files) {
    const f = object(raw);
    if (
      typeof f.path !== 'string' ||
      typeof f.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(f.sha256) ||
      files.has(f.path)
    )
      throw new EvidenceError('Invalid manifest entry');
    files.set(f.path, f.sha256);
  }
  return {
    source: 'local',
    note: unreadable
      ? 'Skipped unreadable SDK point identities: ' + unreadable + '.'
      : undefined,
    paths: files.keys(),
    async read(path, maxBytes) {
      const text = await readFileAt(
        join(dir, path),
        maxBytes,
        budget,
        files.get(path)!,
      );
      return text;
    },
  };
}

async function pointReports(
  files: ReportFiles,
  ref: string,
  point: string,
  section: AisbenchSection,
  selected: string | undefined,
): Promise<AisbenchObservation[]> {
  const paths = new Set(files.paths);
  async function consume(
    r: AisbenchObservation,
    path: string,
    maxBytes: number,
    parse: (text: string) => void,
  ): Promise<void> {
    if (!paths.has(path)) {
      r.notes.push(path + ' was not collected.');
      return;
    }
    try {
      parse(await files.read(path, maxBytes));
    } catch (error) {
      r.notes.push(
        path +
          (isDisplayLimit(error)
            ? ' exceeds the dashboard display limit.'
            : ' could not be verified or read.'),
      );
    }
  }
  const hasEngine =
    paths.has('performance/engine-window.json') ||
    paths.has('performance/engine-series.jsonl');
  function pointReport(): AisbenchObservation {
    const r = emptyReport(ref, point);
    r.source = files.source;
    r.hasEngine = hasEngine;
    if (files.note) r.notes.push(files.note);
    return r;
  }
  if (section === 'engine') {
    const r = pointReport();
    await consume(r, 'performance/engine-window.json', 128 * 1024, (text) =>
      engineWindow(text, r),
    );
    await consume(r, 'performance/engine-series.jsonl', 4 * MiB, (text) => {
      r.samples = engineSeries(text);
    });
    return [r];
  }
  const folders = new Map<string, string>();
  for (const path of paths) {
    const match =
      /^performance\/outputs\/([\w.-]+\/performances\/([\w.-]+))\/([^/]+)$/.exec(
        path,
      );
    if (
      !match ||
      path.length > 512 ||
      path.split('/').some((part) => part === '.' || part === '..')
    )
      continue;
    const [, folder, name, file] = match;
    if (Object.values(suffixes).some((suffix) => file === name + suffix))
      folders.set(folder!, name!);
  }
  limit(folders.size, 16);
  const reports: AisbenchObservation[] = [];
  for (const [folder, name] of folders) {
    const reportId = createHash('sha256').update(folder).digest('hex');
    if (section !== 'summary' && selected !== reportId) continue;
    const r = pointReport();
    r.report = folder;
    r.reportId = reportId;
    const prefix = 'performance/outputs/' + folder + '/' + name;
    if (section === 'summary') {
      await consume(r, prefix + suffixes.totals, 32 * 1024, (text) => {
        const entries = Object.entries(object(JSON.parse(text)));
        limit(entries.length, 128);
        r.totals = Object.fromEntries(
          entries.map(([key, v]) => [key, quantity(object(v).total)]),
        );
      });
      await consume(r, prefix + suffixes.distribution, 64 * 1024, (text) => {
        r.distribution = distribution(text);
      });
    } else if (section === 'requests') {
      await consume(r, prefix + suffixes.timings, 4 * MiB, (text) => {
        const rows = requestTimings(text);
        limit(rows.length, 4096);
        r.timings = rows;
      });
      await consume(r, prefix + suffixes.requests, 4 * MiB, (text) => {
        r.requests = requestRows(text);
      });
    }
    reports.push(r);
  }
  if (section === 'summary' && !reports.length && hasEngine) {
    const r = pointReport();
    r.notes.push('No dataset report was collected for this workload.');
    reports.push(r);
  }
  return reports;
}

export async function readAisbenchReports(
  directory: string | undefined,
  experiment: string,
  callId: string,
  run: string,
  ref: string,
  artifacts: ReportArtifacts,
  snapshot: JsonObject,
  evidence: JsonObject,
  section: AisbenchSection,
  workload?: string,
  reportId?: string,
): Promise<AisbenchObservation[]> {
  const savedRun = object(snapshot.run);
  if (savedRun.runId !== run) return [];
  const points = object(object(savedRun.resultLayout ?? {}).points ?? {});
  const records = new Map(
    (Array.isArray(snapshot.records) ? snapshot.records : []).map((raw) => {
      const record = object(raw);
      return [object(record.key).taskId, record] as const;
    }),
  );
  const entries = (Array.isArray(evidence.entries) ? evidence.entries : []).map(
    (e) => object(e),
  );
  const reports: AisbenchObservation[] = [];
  let roots: string[] | undefined;
  let remaining = 2 * MiB;
  const budget = { bytes: 32 * MiB, scanBytes: 256 * MiB };
  const candidates = Object.entries(points)
    .filter(([, n]) => section === 'summary' || 'c' + n === workload)
    .sort(([, a], [, b]) => Number(a) - Number(b));
  for (const [task, concurrency] of candidates.slice(0, 32)) {
    if (
      typeof concurrency !== 'number' ||
      !Number.isSafeInteger(concurrency) ||
      concurrency < 0
    )
      continue;
    const point = 'c' + concurrency;
    try {
      const record = records.get(task);
      if (
        !record ||
        object(record.key).runId !== run ||
        typeof object(record.key).attemptId !== 'string'
      )
        throw new EvidenceError('Missing recorded attempt');
      const attempt = object(record.key).attemptId;
      const archive = entries.find(
        (e) =>
          e.itemId === task &&
          e.attemptId === attempt &&
          e.id === task + '/' + attempt + '/performance' &&
          e.kind === 'native-result' &&
          e.mediaType === 'application/vnd.rsi.file-tree+json' &&
          e.integrity === 'complete',
      );
      let files: ReportFiles;
      if (archive && typeof archive.artifactRef === 'string') {
        const index = entries.find(
          (e) =>
            e.itemId === task &&
            e.attemptId === attempt &&
            e.id === task + '/' + attempt + '/performance-index' &&
            e.kind === 'native-result' &&
            e.mediaType === 'application/vnd.rsi.file-tree-index+json' &&
            e.integrity === 'complete',
        );
        files = await archivedFiles(
          artifacts,
          archive.artifactRef,
          typeof index?.artifactRef === 'string'
            ? index.artifactRef
            : undefined,
          budget,
        );
      } else {
        if (!directory)
          throw new EvidenceError('Local SDK directory unavailable');
        if (!roots) {
          const base = join(
            await realpath(resolve(directory)),
            'experiments',
            safeId(experiment),
            'traces',
            safeId(callId),
          );
          const attempts = await directories(join(base, 'attempts'));
          limit(attempts.length, 64);
          roots = [base, ...attempts.map((a) => join(base, 'attempts', a))].map(
            (p) => join(p, 'sdk', safeId(run)),
          );
        }
        files = await localFiles(roots, point, record, budget);
      }
      const found = await pointReports(files, ref, point, section, reportId);
      if (!found.length) throw new EvidenceError('No matching dataset files');
      const bytes = Buffer.byteLength(JSON.stringify(found));
      limit(bytes, remaining);
      remaining -= bytes;
      reports.push(...found);
    } catch (error) {
      const r = emptyReport(ref, point);
      const reason = isMissing(error)
        ? 'Missing evidence file or manifest'
        : error instanceof SyntaxError
          ? 'Malformed manifest or evidence JSON'
          : isDisplayLimit(error)
            ? 'Dashboard display limit exceeded'
            : error instanceof EvidenceError
              ? error.message
              : 'Unable to verify or read report evidence';
      r.notes.push(point + ': ' + reason + '.');
      reports.push(r);
    }
  }
  if (candidates.length > 32) {
    const r = emptyReport(ref, '');
    r.notes.push('Only the first 32 workload points can be displayed.');
    reports.push(r);
  }
  return reports;
}
