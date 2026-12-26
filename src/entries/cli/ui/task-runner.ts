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
