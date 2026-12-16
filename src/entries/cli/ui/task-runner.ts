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

export interface TaskLine {
  update(task?: RunningTask): void;
  clear(): void;
  dispose(): void;
}

export function createTaskLine(
  stream: NodeJS.WritableStream & Pick<NodeJS.WriteStream, 'isTTY' | 'columns'>,
): TaskLine {
  let task: RunningTask | undefined;
  let timer: NodeJS.Timeout | undefined;
  let visible = false;
  const clear = (): void => {
    if (visible) stream.write('\r\x1b[K');
    visible = false;
  };
  const render = (): void => {
    if (!task || !stream.isTTY) return;
    const width = Math.max(0, (stream.columns || 80) - 1);
    const duration = formatDuration(Math.max(0, Date.now() - task.startedAt));
    const detail = task.detail ? ` · ${task.detail}` : '';
    const line = fitLine(
      `Running ${task.label}${detail}`,
      width - duration.length - 3,
    );
    // Overwrite and erase the previous tail in one write, without a blank frame.
    stream.write(`\r${fitLine(`${line} · ${duration}`, width)}\x1b[K`);
    visible = true;
  };
  const stop = (): void => {
    clearInterval(timer);
    timer = undefined;
    clear();
  };
  stream.on('resize', render);
  return {
    update(next) {
      task = next;
      if (!task) stop();
      else if (!timer && stream.isTTY) {
        render();
        timer = setInterval(render, 1000);
        timer.unref();
      }
    },
    clear,
    dispose() {
      stream.off('resize', render);
      stop();
    },
  };
}
