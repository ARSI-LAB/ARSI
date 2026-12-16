import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../context/execution/', import.meta.url));
const usage = [
  'node tools/trace.mjs list [--round H] [--offset N --limit N]',
  'node tools/trace.mjs training [TASK] [--round H] [--checks] [--offset N --limit N]',
  'Use --checks with one task for observed failed check IDs. Rollout positions start at 1.',
  'node tools/trace.mjs task TASK [--round H]',
  'node tools/trace.mjs search TEXT [--task TASK] [--round H]',
  'node tools/trace.mjs steps TASK [--round H]',
  'node tools/trace.mjs compare TASK --from H --to H',
  'node tools/trace.mjs show TASK (--seq N | --file FILE) [--lines A-B]',
  'node tools/trace.mjs cite TASK (--seq N | --file FILE) [--lines A-B] [--quote TEXT]',
  'TASK is t0001 or a training task ID. H is a candidate number (default latest).',
  'Filter by --rollout N and --attempt ID. Use source paths or local aliases with --file.',
].join('\n');
const emit = (value) => console.log(JSON.stringify(value));
function read(name) {
  const path = realpathSync(join(root, name));
  if (!path.startsWith(realpathSync(root) + sep))
    throw new Error('Invalid evidence path');
  return readFileSync(path, 'utf8');
}
function integer(value) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error('Expected a nonnegative integer');
  return Number(value);
}
function one(rows, label) {
  if (rows.length !== 1)
    throw new Error('Expected one ' + label + ', found ' + rows.length);
  return rows[0];
}
function source(row) {
  const base = row.dir.slice('context/execution/'.length) + '/';
  const { catalog } = JSON.parse(read(base + 'sources.json'));
  function text(entry) {
    if (!entry?.file) throw new Error('Source unavailable');
    return read(base + entry.file);
  }
  return { catalog, text };
}
function timeline({ catalog, text }) {
  const file = ['trajectory.jsonl', 'session.jsonl']
    .map((path) => catalog.find((c) => c.path === path && c.file))
    .find((c) => c && (c.path === 'session.jsonl' || text(c).trim()));
  if (!file) return [];
  const events = [];
  for (const [i, raw] of text(file).split('\n').entries()) {
    if (!raw.trim()) continue;
    const event = JSON.parse(raw);
    if (!event || typeof event !== 'object') continue;
    const data =
      event.data && typeof event.data === 'object' && !Array.isArray(event.data)
        ? event.data
        : event;
    const type = String(event.type).replace('-', '_');
    const attachment =
      type === 'tool_result' &&
      data.callId &&
      catalog.find(
        (c) =>
          c.toolResult?.callId === data.callId &&
          c.toolResult.seq === (event.seq ?? null) &&
          c.path === String(data.resultRef).split('/').slice(-2).join('/'),
      );
    events.push({ file, line: i + 1, event, type, data, attachment });
  }
  return events;
}
// Match by recorded ID, never assume adjacent lines form a pair.
function steps(events) {
  const steps = [],
    open = new Map();
  for (const event of events) {
    const id = event.data.callId;
    if (event.type === 'tool_call') {
      const step = { call: event };
      steps.push(step);
      if (id) open.set(id, step);
    } else if (event.type === 'tool_result') {
      const step = open.get(id);
      if (step) step.result = event;
      else steps.push({ result: event });
      open.delete(id);
    }
  }
  return steps;
}
function outline({ call, result }) {
  const data = call?.data;
  const input = data?.input ?? data?.arguments;
  const preview = input === undefined ? undefined : JSON.stringify(input);
  return {
    tool: data?.tool ?? data?.name ?? data?.toolName,
    callId: data?.callId ?? result?.data.callId,
    callSeq: call?.event.seq,
    callLine: call?.line,
    resultSeq: result?.event.seq,
    resultLine: result?.line,
    inputPreview: preview?.slice(0, 180),
    inputTruncated: data?.truncated === true,
    output: result?.attachment?.file ?? (result ? result.file.file : null),
    resultRef: result?.data.resultRef,
    previewTruncated: result?.data.truncated === true,
  };
}
function range(text, lines) {
  const all = text.split('\n');
  const [a, b = a, ...extra] = lines
    ? lines.split('-').map(integer)
    : [1, all.length];
  if (extra.length || a < 1 || b < a || b > all.length)
    throw new Error('Invalid line range');
  return { startLine: a, endLine: b, body: all.slice(a - 1, b).join('\n') };
}
function inspect(action, row, options) {
  const src = source(row);
  let entry,
    callId,
    lines = options.lines;
  if ((options.seq === undefined) === (options.file === undefined))
    throw new Error('Specify one of --seq or --file');
  if (options.file !== undefined) {
    entry = one(
      src.catalog.filter(
        (c) => c.path === options.file || c.file === options.file,
      ),
      'source',
    );
    callId = entry.toolResult?.callId;
  } else {
    const events = timeline(src);
    const hit = one(
      events.filter((e) => e.event.seq === integer(options.seq)),
      'recorded event',
    );
    const pair = steps(events).find((s) => s.call === hit || s.result === hit);
    if (action === 'show') {
      for (const e of pair ? [pair.call, pair.result] : [hit])
        if (e) emit({ path: e.file.path, line: e.line, event: e.event });
      entry = pair?.result?.attachment;
      if (!entry?.file) {
        if (pair?.result?.data.truncated || pair?.result?.data.resultRef)
          console.log(
            'Full result unavailable. Only the recorded preview is shown.',
          );
        if (lines)
          throw new Error(
            'No linked output lines. Use --file for source lines.',
          );
        return;
      }
    } else {
      callId = hit.data.callId;
      if (hit.attachment?.file && lines) entry = hit.attachment;
      else {
        if (lines)
          throw new Error(
            'No linked attachment. Use --file to cite other lines.',
          );
        entry = hit.file;
        lines = String(hit.line);
      }
    }
  }
  const { startLine, endLine, body } = range(src.text(entry), lines);
  if (action === 'show') {
    emit({ source: entry, startLine, endLine });
    console.log(body);
    return;
  }
  const quote = options.quote ?? body;
  const at = body.indexOf(quote);
  if (
    !quote.trim() ||
    [...quote].length > 500 ||
    at < 0 ||
    at >= body.split('\n')[0].length ||
    quote.split('\n').length !== endLine - startLine + 1
  )
    throw new Error(
      'Use --lines and/or --quote to select exact text up to 500 characters on the specified lines',
    );
  if (
    options.checkCallId &&
    !callId &&
    !entry.path.startsWith('tool-outputs/')
  ) {
    try {
      const event = JSON.parse(body.split('\n')[0]);
      callId = (
        event?.data &&
        typeof event.data === 'object' &&
        !Array.isArray(event.data)
          ? event.data
          : event
      )?.callId;
    } catch {
      /* Plain-text sources have no event metadata. */
    }
  }
  const { taskId, round, rollout, attemptId } = row;
  return {
    taskId,
    round,
    rollout,
    attemptId,
    path: entry.path,
    startLine,
    endLine,
    quote,
    ...(typeof callId === 'string' && callId ? { callId } : {}),
  };
}

function executionIndex() {
  return read('index.jsonl')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

// Preflight runs in the editable workspace. The host independently checks the original evidence.
export function checkCitations(manifest, currentRound) {
  const index = executionIndex();
  function checkList(citations, location, currentOnly = false) {
    const seen = new Set();
    for (const [i, c] of citations.entries()) {
      try {
        const round = c.round === undefined ? currentRound : c.round;
        if (currentOnly && round !== currentRound)
          throw new Error(
            'Response citations must reference the current round',
          );
        const rows = index.filter((r) => r.round === round);
        if (!rows.length) throw new Error('Unknown round ' + round);
        const tasks = rows.filter(
          (r) => r.taskId === c.taskId || r.dir.split('/')[2] === c.taskId,
        );
        if (new Set(tasks.map((r) => r.taskId)).size !== 1)
          throw new Error('Unknown or ambiguous taskId ' + c.taskId);
        const attempts = tasks.filter((r) => r.rollout === c.rollout);
        if (!attempts.length) throw new Error('Unknown rollout ' + c.rollout);
        const row = one(
          attempts.filter(
            (r) => c.attemptId === null || r.attemptId === c.attemptId,
          ),
          'attemptId for ' + c.taskId,
        );
        if (
          !Number.isSafeInteger(c.startLine) ||
          !Number.isSafeInteger(c.endLine) ||
          c.startLine < 1 ||
          c.endLine < c.startLine
        )
          throw new Error('Invalid startLine or endLine');
        if (typeof c.path !== 'string' || !c.path)
          throw new Error('Missing source path');
        if (typeof c.quote !== 'string' || !c.quote.trim())
          throw new Error('Missing quote');
        const result = inspect('cite', row, {
          file: c.path,
          lines: c.startLine + '-' + c.endLine,
          quote: c.quote,
          checkCallId: c.callId !== undefined,
        });
        if (c.callId !== undefined && c.callId !== result.callId)
          throw new Error('callId does not match the event');
        const key = JSON.stringify([
          c.round,
          row.taskId,
          c.rollout,
          c.attemptId,
          result.path,
          c.startLine,
          c.endLine,
          c.quote,
          c.callId,
        ]);
        if (seen.has(key)) throw new Error('Duplicate citation');
        seen.add(key);
      } catch (error) {
        throw new Error(
          location +
            '[' +
            i +
            ']: ' +
            error.message +
            ' (use node tools/trace.mjs cite)',
        );
      }
    }
  }
  manifest.patterns.forEach((p, i) => {
    checkList(p.citations, 'patterns[' + i + '].citations');
    checkList(p.counterEvidence, 'patterns[' + i + '].counterEvidence');
    if (
      !p.citations.some(
        (c) => c.round === undefined || c.round === currentRound,
      )
    )
      throw new Error('patterns[' + i + '] needs current training evidence');
  });
  manifest.responses.forEach((r, i) =>
    checkList(r.citations ?? [], 'responses[' + i + '].citations', true),
  );
}
function main() {
  const {
    positionals: [action, arg, ...extra],
    values: opts,
  } = parseArgs({
    allowPositionals: true,
    options: {
      checks: { type: 'boolean' },
      ...Object.fromEntries(
        [
          'task',
          'offset',
          'limit',
          'round',
          'rollout',
          'attempt',
          'from',
          'to',
          'seq',
          'file',
          'lines',
          'quote',
        ].map((name) => [name, { type: 'string' }]),
      ),
    },
  });
  if (!action || action === 'help') return console.log(usage);
  if (
    ![
      'list',
      'training',
      'task',
      'search',
      'steps',
      'compare',
      'show',
      'cite',
    ].includes(action) ||
    extra.length ||
    (!['training', 'list'].includes(action) && !arg)
  )
    throw new Error(usage);
  const index = executionIndex();
  const offset = integer(opts.offset ?? '0');
  const limit = integer(opts.limit ?? '50');
  if (action === 'training') {
    const summaryPath = new URL('../context/training.json', import.meta.url);
    if (!existsSync(summaryPath))
      throw new Error('No training feedback in this evidence view');
    const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
    const round =
      opts.round === undefined ? summary.round : integer(opts.round);
    if (!index.some((r) => r.round === round))
      throw new Error('No training feedback for H' + round);
    const data = (kind) =>
      JSON.parse(
        readFileSync(
          new URL('data/H' + round + '-' + kind + '.json', import.meta.url),
          'utf8',
        ),
      );
    const tasks =
      (round === summary.round && summary.tasks) || data('training');
    const filter = arg ?? opts.task;
    const aliases = new Set(
      index
        .filter((r) => r.round === round && r.taskId === filter)
        .map((r) => r.dir.split('/')[2]),
    );
    const matches = tasks.filter(
      (t) => !filter || t.id === filter || aliases.has(t.id),
    );
    if (!matches.length) throw new Error('Unknown training task');
    if (opts.checks) {
      if (!filter) throw new Error('Use --checks with a single training task');
      const item = one(matches, 'training task');
      const ids = data('checks')[item.id];
      const withChecks = ({ failedCheckCount: _count, ...result }, i) => ({
        ...result,
        failedChecks: ids[i],
      });
      return emit(
        item.rollouts
          ? { ...item, rollouts: item.rollouts.map(withChecks) }
          : withChecks(item, 0),
      );
    }
    for (const item of matches.slice(offset, offset + limit)) emit(item);
    return;
  }
  const rounds =
    action === 'compare'
      ? [integer(opts.from), integer(opts.to)]
      : [
          opts.round === undefined
            ? Math.max(...index.map((row) => row.round))
            : integer(opts.round),
        ];
  const task = action === 'search' ? opts.task : arg;
  for (const round of rounds) {
    const selected = index.filter(
      (row) =>
        row.round === round &&
        (!task || task === row.taskId || task === row.dir.split('/')[2]) &&
        (opts.rollout === undefined || row.rollout === integer(opts.rollout)) &&
        (opts.attempt === undefined || row.attemptId === opts.attempt),
    );
    if (!selected.length)
      throw new Error('No matching training attempts in H' + round);
    if (action === 'cite' || action === 'show') {
      const result = inspect(
        action,
        one(selected, 'attempt (filter with --rollout or --attempt)'),
        opts,
      );
      if (action === 'cite') emit(result);
      return;
    }
    if (action === 'list') {
      const byTask = new Map();
      for (const row of selected) {
        const id = row.dir.split('/')[2];
        if (!byTask.has(id))
          byTask.set(id, { id, taskId: row.taskId, rollouts: [] });
        const item = byTask.get(id);
        if (!item.rollouts.includes(row.rollout))
          item.rollouts.push(row.rollout);
      }
      for (const item of [...byTask.values()].slice(offset, offset + limit))
        emit(item);
      continue;
    }
    for (const row of selected) {
      const src = source(row);
      if (action === 'search') {
        for (const c of src.catalog) {
          if (!c.file) continue;
          for (const [i, line] of src.text(c).split('\n').entries()) {
            const at = line.indexOf(arg);
            if (at >= 0)
              emit({
                dir: row.dir,
                file: c.file,
                line: i + 1,
                match: line.slice(Math.max(0, at - 100), at + arg.length + 100),
              });
          }
        }
      } else if (action === 'task')
        emit({
          ...row,
          files: src.catalog.map((c) => c.file).filter(Boolean),
          sources: row.dir + '/sources.json',
        });
      else {
        const events = timeline(src);
        const answer = src.catalog.find((c) => c.file === 'final-answer.md');
        emit({
          ...row,
          trajectory: events[0]?.file.file ?? null,
          steps: steps(events).map(outline),
          ...(action === 'compare'
            ? { finalAnswer: answer ? src.text(answer) : null }
            : {}),
        });
      }
    }
  }
}
if (import.meta.main)
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
