import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  AisbenchObservation,
  NativeDataTable,
} from '../../contracts/aisbench-observation.js';
import { object } from '../../shared/json.js';
import { requestTimings } from './aisbench-timeline.js';
import { safeId } from '../storage/index.js';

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
  digest?: string,
): Promise<string> {
  if ((await realpath(path)) !== path) throw new Error('Linked report file');
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes)
      throw new Error('Unsupported report file size');
    const bytes = await file.readFile();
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
  return {
    columns: ['Request ID', 'Outcome', 'Input tokens', 'Output tokens'],
    rows: text
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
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
  const records = text
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => object(JSON.parse(line)));
  const columns = [
    ...new Set(records.flatMap((row) => Object.keys(object(row.values ?? {})))),
  ];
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

async function pointReports(
  dir: string,
  measurementRef: string,
  workload: string,
): Promise<AisbenchObservation[]> {
  const manifest = object(
    JSON.parse(await readFileAt(join(dir, 'files.json'), 8 * 1024 * 1024)),
  );
  if (!Array.isArray(manifest.files))
    throw new Error('Missing report manifest entries');
  const files = new Map<string, string>();
  const datasets = new Map<string, string>();
  for (const raw of manifest.files) {
    const f = object(raw);
    if (
      typeof f.path !== 'string' ||
      typeof f.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(f.sha256)
    )
      continue;
    const match =
      /^(performance\/outputs\/[\w.-]+\/performances\/([\w.-]+))\/([\w.-]+)\.(json|csv|jsonl)$/.exec(
        f.path,
      );
    if (
      match &&
      !f.path.split('/').some((part) => part === '.' || part === '..') &&
      (match[3] === match[2] || match[3] === match[2] + '_details')
    )
      datasets.set(match[1]!, match[2]!);
    files.set(f.path, f.sha256);
  }
  const reports: AisbenchObservation[] = [];
  for (const [folder, name] of datasets) {
    const report: AisbenchObservation = {
      measurementRef,
      workload,
      report: folder.replace('performance/outputs/', ''),
      totals: {},
      distribution: emptyTable(),
      requests: emptyTable(),
      engine: emptyTable(),
      samples: emptyTable(),
      timings: [],
      engineStatus: '',
      notes: [],
    };
    async function consume(
      path: string,
      parse: (s: string) => void,
    ): Promise<void> {
      const digest = files.get(path);
      if (!digest) {
        report.notes.push(path + ' was not collected.');
        return;
      }
      try {
        parse(await readFileAt(join(dir, path), 64 * 1024 * 1024, digest));
      } catch {
        report.notes.push(path + ' could not be verified or read.');
      }
    }
    await consume(folder + '/' + name + '.json', (text) => {
      const entries = Object.entries(object(JSON.parse(text))).map(
        ([key, raw]) => [key, quantity(object(raw).total)],
      );
      report.totals = Object.fromEntries(entries);
    });
    await consume(folder + '/' + name + '.csv', (text) => {
      report.distribution = distribution(text);
    });
    await consume(folder + '/' + name + '_plot.html', (text) => {
      report.timings = requestTimings(text);
    });
    await consume(folder + '/' + name + '_details.jsonl', (text) => {
      report.requests = requestRows(text);
    });
    await consume('performance/engine-window.json', (text) =>
      engineWindow(text, report),
    );
    await consume('performance/engine-series.jsonl', (text) => {
      report.samples = engineSeries(text);
    });
    reports.push(report);
  }
  return reports;
}

export async function readAisbenchReports(
  directory: string,
  experiment: string,
  callId: string,
  run: string,
  ref: string,
): Promise<AisbenchObservation[]> {
  const base = join(
    await realpath(resolve(directory)),
    'experiments',
    safeId(experiment),
    'calls',
    safeId(callId),
  );
  const attempts = join(base, 'attempts');
  const locations = [
    base,
    ...(await directories(attempts)).map((a) => join(attempts, a)),
  ];
  const reports: AisbenchObservation[] = [];
  for (const location of locations) {
    const root = join(location, 'sdk', safeId(run));
    for (const point of (await directories(root)).filter((d) =>
      /^c\d+$/.test(d),
    )) {
      try {
        reports.push(...(await pointReports(join(root, point), ref, point)));
      } catch (error) {
        if (!isMissing(error))
          throw new Error('Unable to read AISBench file manifest');
      }
    }
  }
  return reports;
}
