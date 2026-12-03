import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { TokenBudgetProgress } from '../../../shared/task-progress.js';
import type { RunningTask } from '../logging/index.js';
import type { TaskSpinner, TokenPanel } from './task-runner.js';

type OutputStream = 'stdout' | 'stderr';
type TerminalMessage =
  | { stream: OutputStream; text: string }
  | { task: RunningTask | null; tokens?: TokenPanel };

interface PendingMessage {
  message: TerminalMessage;
  bytes: number;
  important: boolean;
}

const rendererPath = fileURLToPath(import.meta.url);
const maxPendingMessages = 128;
const maxPendingBytes = 128 * 1024;
const maxBatchMessages = 16;
const maxTokenRows = 6;
const finishTimeoutMs = 500;
const ack = 'terminal-written';

function clipText(text: string, limit: number, suffix: string): string {
  if (Buffer.byteLength(text) <= limit) return text;
  const end = limit - Buffer.byteLength(suffix);
  if (end < 0) return '';
  const prefix = Buffer.from(text.slice(0, limit)).subarray(0, end);
  return new TextDecoder().decode(prefix, { stream: true }) + suffix;
}

function tokenPanel(progress: TokenBudgetProgress): TokenPanel {
  const entries = Object.entries(progress.components);
  const row = ([binding, amount]: (typeof entries)[number]) => ({
    name: clipText(binding.replace(/^_(memory|reflection)$/, '$1'), 96, '…'),
    total: amount.totalTokens,
    round: progress.round?.components[binding]?.totalTokens ?? 0,
  });
  const visible =
    entries.length > maxTokenRows ? maxTokenRows - 1 : maxTokenRows;
  const rows = entries.slice(0, visible).map(row);
  if (entries.length > visible) {
    const rest = { name: 'Other', total: 0, round: 0 };
    for (const [binding, amount] of entries.slice(visible)) {
      rest.total += amount.totalTokens;
      rest.round += progress.round?.components[binding]?.totalTokens ?? 0;
    }
    rows.push(rest);
  }
  const iteration = progress.round?.iteration;
  return {
    used: progress.totalTokens,
    limit: progress.limit,
    unreportedRequests: progress.unreportedRequests,
    rows,
    ...(iteration === undefined
      ? {}
      : {
          roundLabel: clipText(
            `${iteration.loopPath.replace(/^steps\//, '')} #${iteration.index + 1}`,
            192,
            '…',
          ),
        }),
  };
}

export function startTerminalRenderer(
  tty: Record<OutputStream, boolean>,
): TerminalRenderer | undefined {
  try {
    return new TerminalRenderer(
      fork(rendererPath, [], {
        execArgv: rendererPath.endsWith('.ts')
          ? ['--import', import.meta.resolve('tsx')]
          : [],
        stdio: [
          'ignore',
          tty.stdout ? 'inherit' : 'ignore',
          tty.stderr ? 'inherit' : 'ignore',
          'ipc',
        ],
      }),
    );
  } catch {
    // The terminal can be unavailable independently of the command.
    return undefined;
  }
}

export class TerminalRenderer {
  private readonly pending: PendingMessage[] = [];
  private readonly exited: Promise<void>;
  private queuedBytes = 0;
  private awaitingAck = false;
  private closing = false;
  private stopped = false;

  constructor(private readonly child: ChildProcess) {
    this.exited = new Promise((resolve) => {
      const settle = (): void => {
        this.stopSending();
        resolve();
      };
      child.once('exit', settle);
      child.on('error', () => {
        this.disconnect();
        if (child.pid === undefined) settle();
      });
    });
    child.once('disconnect', () => this.stopSending());
    child.on('message', (message) => {
      if (message !== ack || !this.awaitingAck) return;
      this.awaitingAck = false;
      this.sendNext();
    });
  }

  write(stream: OutputStream, text: string, important = false): void {
    if (this.stopped || this.closing) return;
    const clipped = clipText(text, maxPendingBytes, '…\n');
    this.enqueue(
      { stream, text: clipped },
      Buffer.byteLength(clipped),
      important,
    );
  }

  setTask(task?: RunningTask, progress?: TokenBudgetProgress): void {
    if (this.stopped || this.closing) return;
    const previous = this.pending.findIndex(({ message }) => 'task' in message);
    if (previous >= 0) this.remove(previous);
    if (!task) {
      this.enqueue({ task: null }, 0, false);
      return;
    }
    const tokens = progress && tokenPanel(progress);
    const panelBytes = tokens ? Buffer.byteLength(JSON.stringify(tokens)) : 0;
    const limit = maxPendingBytes - panelBytes;
    const label = clipText(task.label, limit, '…');
    const labelBytes = Buffer.byteLength(label);
    const detail = clipText(task.detail ?? '', limit - labelBytes, '…');
    this.enqueue(
      {
        task: { label, detail, startedAt: task.startedAt },
        ...(tokens && { tokens }),
      },
      labelBytes + Buffer.byteLength(detail) + panelBytes,
      false,
    );
  }

  async finish(): Promise<void> {
    this.closing = true;
    const timeout = setTimeout(() => this.kill(), finishTimeoutMs);
    try {
      this.sendNext();
      await this.exited;
    } finally {
      clearTimeout(timeout);
    }
  }

  kill(): void {
    this.stopSending();
    if (this.child.exitCode === null && this.child.signalCode === null)
      this.child.kill('SIGKILL');
  }

  private remove(index: number): void {
    const [entry] = this.pending.splice(index, 1);
    this.queuedBytes -= entry.bytes;
  }

  private enqueue(
    message: TerminalMessage,
    bytes: number,
    important: boolean,
  ): void {
    while (
      this.pending.length >= maxPendingMessages ||
      this.queuedBytes + bytes > maxPendingBytes
    ) {
      const progress = this.pending.findIndex(
        ({ message }) => 'task' in message,
      );
      const evict =
        progress >= 0
          ? progress
          : this.pending.findIndex(({ important }) => !important);
      if (evict < 0 && !important) return;
      this.remove(evict < 0 ? 0 : evict);
    }
    this.pending.push({ message, bytes, important });
    this.queuedBytes += bytes;
    this.sendNext();
  }

  private sendNext(): void {
    if (this.stopped || this.awaitingAck || !this.child.connected) return;
    if (!this.pending.length) {
      if (this.closing) this.disconnect();
      return;
    }
    const batch = this.pending.splice(0, maxBatchMessages);
    this.queuedBytes -= batch.reduce((sum, entry) => sum + entry.bytes, 0);
    this.awaitingAck = true;
    try {
      // send's callback tracks transport errors, while ack tracks terminal writes.
      this.child.send(
        batch.map(({ message }) => message),
        (error) => {
          if (error) this.disconnect();
        },
      );
    } catch {
      this.disconnect();
    }
  }

  private stopSending(): void {
    this.stopped = true;
    this.pending.length = 0;
    this.queuedBytes = 0;
  }

  private disconnect(): void {
    this.stopSending();
    if (this.child.connected) this.child.disconnect();
  }
}

type Write = (
  text: string,
  callback: (error?: Error | null) => void,
) => boolean;

function writeAndWait(write: Write, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    write(text, (error) => (error ? reject(error) : resolve()));
  });
}

function serveTerminalRenderer(): void {
  // The command owns cancellation. A foreground SIGINT also reaches this child.
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => {});

  let spinner: TaskSpinner | undefined;
  let writing = Promise.resolve();
  const stderr = process.stderr;
  // Flush Ora's pending writes without triggering another redraw through its hook.
  const writeStderr = stderr.write.bind(stderr);

  const disconnect = (): void => {
    if (process.connected) process.disconnect?.();
  };
  process.stdout.on('error', disconnect);
  stderr.on('error', disconnect);

  async function render(batch: TerminalMessage[]): Promise<void> {
    for (const message of batch) {
      if ('task' in message) {
        if (message.task && !spinner) {
          const { createTaskSpinner } = await import('./task-runner.js');
          spinner = createTaskSpinner(stderr);
        }
        spinner?.update(message.task ?? undefined, message.tokens);
      } else {
        const stream = process[message.stream];
        await writeAndWait(stream.write.bind(stream), message.text);
      }
    }
    if (spinner) await writeAndWait(writeStderr, '');
  }

  process.on('message', (batch: TerminalMessage[]) => {
    writing = render(batch);
    void writing.then(() => {
      if (process.connected)
        process.send?.(ack, undefined, undefined, (error) => {
          if (error) disconnect();
        });
    }, disconnect);
  });
  process.once('disconnect', () => {
    void writing
      .finally(async () => {
        if (!spinner) return;
        spinner.dispose();
        await writeAndWait(writeStderr, '');
      })
      .catch(() => {});
  });
}

if (process.send && process.argv[1] === rendererPath) serveTerminalRenderer();
