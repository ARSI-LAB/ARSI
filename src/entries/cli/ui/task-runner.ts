import ora from 'ora';
import stringWidth from 'string-width';
import { formatDuration } from '../../../shared/call-log.js';
import type { RunningTask } from '../logging/index.js';

const segmenter = new Intl.Segmenter();

function fitLine(text: string, width: number): string {
  if (width < 1) return '';
  if (stringWidth(text) <= width) return text;
  let result = '';
  let remaining = width - 1;
  for (const { segment } of segmenter.segment(text)) {
    const columns = stringWidth(segment);
    if (columns > remaining) break;
    remaining -= columns;
    result += segment;
  }
  return `${result.trimEnd()}…`;
}

export interface TokenPanel {
  used: number;
  limit?: number;
  unreportedRequests: number;
  roundLabel?: string;
  rows: readonly { name: string; round: number; total: number }[];
}

const tokenCount = new Intl.NumberFormat('en-US');

export function formatTokenPanel(
  panel: TokenPanel,
  width: number,
  height: number,
): string {
  const { used, limit, roundLabel, rows, unreportedRequests } = panel;
  const usedText = tokenCount.format(used);
  let summary = `Tokens ${usedText} · unlimited`;
  if (limit !== undefined) {
    const difference = limit - used;
    const progress =
      limit > 0 ? ` (${((used / limit) * 100).toFixed(1)}%)` : '';
    const balance = `${tokenCount.format(Math.abs(difference))} ${difference < 0 ? 'over' : 'left'}`;
    summary = `Tokens ${usedText} / ${tokenCount.format(limit)}${progress} · ${balance}`;
  }
  if (unreportedRequests)
    summary += ` · ${tokenCount.format(unreportedRequests)} unreported`;
  const numberWidth = Math.max(10, usedText.length);
  const componentWidth = width - 2 * numberWidth - 4;
  const heading = [summary, ...(roundLabel ? [`Policy ${roundLabel}`] : [])];
  const rowLimit = height - heading.length - 2;
  if (componentWidth < 9 || rowLimit < 1) return fitLine(summary, width);
  let visibleRows = rows;
  if (rows.length > rowLimit) {
    const other = { name: 'Other', round: 0, total: 0 };
    for (const entry of rows.slice(rowLimit - 1)) {
      other.round += entry.round;
      other.total += entry.total;
    }
    visibleRows = [...rows.slice(0, rowLimit - 1), other];
  }
  const row = (name: string, round: string, total: string): string => {
    const label = fitLine(name, componentWidth);
    return (
      label +
      ' '.repeat(componentWidth - stringWidth(label) + 2) +
      round.padStart(numberWidth) +
      '  ' +
      total.padStart(numberWidth)
    );
  };
  return [
    ...heading.map((line) => fitLine(line, width)),
    row('Component', 'This round', 'Experiment'),
    ...visibleRows.map(({ name, round, total }) =>
      row(name, tokenCount.format(round), tokenCount.format(total)),
    ),
    row(
      'Total',
      tokenCount.format(rows.reduce((sum, entry) => sum + entry.round, 0)),
      usedText,
    ),
  ].join('\n');
}

export interface TaskSpinner {
  update(task?: RunningTask, tokens?: TokenPanel): void;
  dispose(): void;
}

export function createTaskSpinner(
  stream: NodeJS.WritableStream &
    Pick<
      NodeJS.WriteStream,
      'isTTY' | 'columns' | 'cursorTo' | 'clearLine' | 'moveCursor'
    > &
    Partial<Pick<NodeJS.WriteStream, 'rows'>>,
): TaskSpinner {
  let task: RunningTask | undefined;
  let tokens: TokenPanel | undefined;
  let panel = '';
  // Reserve the spinner glyph, its space and the last terminal column.
  const available = (): number => Math.max(0, (stream.columns || 80) - 3);
  const duration = (): string =>
    task ? `· ${formatDuration(Math.max(0, Date.now() - task.startedAt))}` : '';
  const spinner = ora({
    stream,
    isEnabled: Boolean(stream.isTTY),
    discardStdin: false,
    suffixText: () => {
      const timer = fitLine(
        duration(),
        available() - stringWidth(spinner.text) - 1,
      );
      return panel ? `${timer}\n${panel}` : timer;
    },
  });
  const refreshText = (): void => {
    if (!task || !spinner.isEnabled) return;
    const width = available();
    // Leave room for the timer to grow across its usual digit changes.
    const timer = Math.min(
      Math.max(8, stringWidth(duration())),
      Math.floor(width / 2),
    );
    const detail = task.detail ? ` · ${task.detail}` : '';
    spinner.text = fitLine(`Running ${task.label}${detail}`, width - timer - 1);
    panel = tokens
      ? formatTokenPanel(tokens, width, Math.max(1, (stream.rows || 24) - 2))
      : '';
  };
  stream.on('resize', refreshText);
  return {
    update(next, nextTokens) {
      if (next === task && nextTokens === tokens) return;
      task = next;
      tokens = nextTokens;
      if (task && spinner.isEnabled) {
        refreshText();
        if (!spinner.isSpinning) spinner.start();
      } else if (spinner.isSpinning) spinner.stop();
    },
    dispose() {
      stream.off('resize', refreshText);
      if (spinner.isSpinning) spinner.stop();
    },
  };
}
