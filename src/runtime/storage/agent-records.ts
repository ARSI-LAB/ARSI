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
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { constants } from 'node:fs';
import type {
  AgentObservation,
  AgentRecord,
} from '../../contracts/models/agent-record.js';
import { readAgentCollaboration } from '../../shared/observation/agent-collaboration.js';
import { agentRecordRound } from '../../shared/observation/agent-round.js';
import { atomic } from './index.js';

interface AgentDelegation {
  parentRunId: string;
  sequence: number;
  message: string | null;
}

function parseRecord(line: string): AgentRecord {
  const record: AgentRecord = JSON.parse(line);
  agentRecordRound(record?.round);
  return record;
}

/** One call owns one writer, stored separately from the editable project. */
export class FileAgentRecorder {
  private sequence = 0;
  private descriptor: number | undefined;
  readonly directory: string;
  constructor(callDirectory: string) {
    this.directory = join(callDirectory, 'agent');
    mkdirSync(join(this.directory, 'payloads'), {
      recursive: true,
      mode: 0o700,
    });
    this.descriptor = openSync(
      join(this.directory, 'events.jsonl'),
      'wx',
      0o600,
    );
  }
  record(observation: AgentObservation, round = 1): void {
    if (this.descriptor === undefined)
      throw new Error('Agent record is closed');
    agentRecordRound(round);
    const text = JSON.stringify(observation.event);
    const event = { ...observation.event };
    let payload: AgentRecord['payload'] = null;
    if (Buffer.byteLength(text) > 8192) {
      const ref = createHash('sha256').update(text).digest('hex');
      const bytes = Buffer.from(text);
      // Identical content is immutable and may be referenced more than once.
      const path = join(this.directory, 'payloads', ref);
      let file: number;
      try {
        file = openSync(path, 'wx', 0o600);
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'EEXIST'
          )
        )
          throw error;
        file = -1;
      }
      if (file !== -1) {
        try {
          writeFileSync(file, bytes);
          fsyncSync(file);
        } finally {
          closeSync(file);
        }
      }
      payload = { ref, bytes: bytes.length };
      // Keep identities and status inline so lazy bodies remain filterable and pairable.
      if ('text' in event) event.text = '';
      if ('thinking' in event) event.thinking = '';
      if ('input' in event) event.input = null;
      if ('output' in event) event.output = null;
    }
    const record: AgentRecord = {
      sequence: this.sequence + 1,
      round,
      type: observation.event.type,
      recordedAt: new Date().toISOString(),
      runId: observation.runId,
      ...(observation.native ? { native: observation.native } : {}),
      event,
      payload,
    };
    const bytes = Buffer.from(JSON.stringify(record) + '\n');
    writeFileSync(this.descriptor, bytes);
    this.sequence++;
  }
  async close(seal = true): Promise<void> {
    if (this.descriptor === undefined) return;
    const file = this.descriptor;
    this.descriptor = undefined;
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    if (seal) await atomic(join(this.directory, 'seal.json'), this.sequence);
  }
}

export async function readAgentRecords(
  callDirectory: string,
  after: number,
  limit: number,
  finished: boolean,
  submittedRunId = 'main',
): Promise<{
  items: AgentRecord[];
  nextAfter: number;
  recording: 'open' | 'closed' | 'interrupted';
  gaps: number;
  submitted: AgentRecord | null;
  delegation: AgentDelegation | null;
  finalResponses: { runId: string; sequence: number }[];
  total: number;
}> {
  if (
    !Number.isSafeInteger(after) ||
    after < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new Error('Invalid agent record cursor');
  const directory = join(callDirectory, 'agent');
  const sealedSequence = await readFile(join(directory, 'seal.json'), {
    encoding: 'utf8',
    flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  })
    .then((seal) => (/^\d+$/.test(seal) ? Number(seal) : NaN))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
  const file = await open(
    join(directory, 'events.jsonl'),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  const items: AgentRecord[] = [];
  let total = 0,
    tail = '',
    interrupted = false,
    gaps = 0;
  let submitted: AgentRecord | null = null;
  const pendingSpawns = new Map<string, AgentRecord>();
  let delegation: AgentDelegation | null = null;
  const finalResponses = new Map<string, number>();
  const stream = file.createReadStream({ autoClose: false, encoding: 'utf8' });
  try {
    for await (const chunk of stream) {
      tail += chunk;
      let end: number;
      while ((end = tail.indexOf('\n')) !== -1) {
        const line = tail.slice(0, end);
        tail = tail.slice(end + 1);
        let record: AgentRecord;
        try {
          record = parseRecord(line);
        } catch {
          interrupted = true;
          break;
        }
        if (record.sequence !== total + 1) {
          interrupted = true;
          break;
        }
        total = record.sequence;
        if (
          record.event?.type === 'message.completed' &&
          record.event.phase === 'final_answer'
        )
          finalResponses.set(record.runId, record.sequence);
        if (record.type === 'observation.gap') gaps++;
        if (record.runId === submittedRunId && record.type === 'task.submitted')
          submitted ??= record;
        if (submittedRunId !== 'main' && record.runId !== submittedRunId) {
          const { event } = record;
          if (
            event.type === 'subagent.activity' &&
            event.activity === 'started' &&
            event.childRunId === submittedRunId &&
            !delegation
          ) {
            const activity = await restoreAgentEvent(callDirectory, record);
            delegation = {
              parentRunId: record.runId,
              sequence: record.sequence,
              message:
                activity.type === 'subagent.activity' && activity.text
                  ? activity.text
                  : null,
            };
          }
          if (event.type === 'tool.started' && event.name === 'spawnAgent') {
            pendingSpawns.set(
              JSON.stringify([record.round, record.runId, event.toolCallId]),
              record,
            );
          } else if (event.type === 'tool.completed') {
            const key = JSON.stringify([
              record.round,
              record.runId,
              event.toolCallId,
            ]);
            const start = pendingSpawns.get(key);
            pendingSpawns.delete(key);
            if (
              !delegation?.message &&
              (start || event.name === 'spawnAgent')
            ) {
              const completed = await restoreAgentEvent(callDirectory, record);
              const spawn =
                completed.type === 'tool.completed'
                  ? readAgentCollaboration(completed.output)
                  : null;
              if (
                spawn?.tool === 'spawnAgent' &&
                spawn.targets.includes(submittedRunId)
              ) {
                const started =
                  start && (await restoreAgentEvent(callDirectory, start));
                const request =
                  started && started.type === 'tool.started'
                    ? readAgentCollaboration(started.input)
                    : null;
                delegation = {
                  parentRunId: record.runId,
                  sequence: start?.sequence ?? record.sequence,
                  message: request?.message ?? spawn.message,
                };
              }
            }
          }
        }
        if (record.sequence > after && items.length < limit) items.push(record);
      }
      if (interrupted) break;
    }
    interrupted ||= tail.length > 0;
  } finally {
    stream.destroy();
    await file.close();
  }
  return {
    items,
    total,
    nextAfter: items.at(-1)?.sequence ?? after,
    recording:
      interrupted ||
      (sealedSequence === null ? finished : sealedSequence !== total)
        ? 'interrupted'
        : sealedSequence === null
          ? 'open'
          : 'closed',
    gaps,
    submitted,
    delegation,
    finalResponses: Array.from(finalResponses, ([runId, sequence]) => ({
      runId,
      sequence,
    })),
  };
}

async function restoreAgentEvent(
  callDirectory: string,
  record: AgentRecord,
): Promise<AgentRecord['event']> {
  return record.payload
    ? JSON.parse(
        (await readAgentPayload(callDirectory, record.payload.ref)).toString(
          'utf8',
        ),
      )
    : record.event;
}

export async function readAgentPayload(
  callDirectory: string,
  ref: string,
): Promise<Buffer> {
  if (!/^[a-f0-9]{64}$/.test(ref))
    throw new Error('Invalid agent payload reference');
  const file = await open(
    join(callDirectory, 'agent', 'payloads', ref),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const bytes = await file.readFile();
    if (createHash('sha256').update(bytes).digest('hex') !== ref)
      throw new Error('Agent payload digest mismatch');
    return bytes;
  } finally {
    await file.close();
  }
}

/** Full content is streamed on demand; the caller owns destroying the stream. */
export async function streamAgentPayload(
  callDirectory: string,
  ref: string,
): Promise<import('node:fs').ReadStream> {
  if (!/^[a-f0-9]{64}$/.test(ref))
    throw new Error('Invalid agent payload reference');
  const file = await open(
    join(callDirectory, 'agent', 'payloads', ref),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile())
      throw new Error('Agent payload must be a regular file');
    return file.createReadStream({ autoClose: true });
  } catch (error) {
    await file.close();
    throw error;
  }
}

/**
 * Read complete trace rows, resolving lazy payloads only within the caller's
 * projection budget. A compact row still identifies an omitted payload.
 */
export async function readAgentTrace(
  callDirectory: string,
  budget: {
    remaining: number;
    truncated: boolean;
    resolvePayloads?: boolean;
  } = {
    remaining: Infinity,
    truncated: false,
  },
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const file = await open(
    join(callDirectory, 'agent', 'events.jsonl'),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  const stream = file.createReadStream({ autoClose: false, encoding: 'utf8' });
  try {
    const output: string[] = [];
    let tail = '';
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      tail += chunk;
      let end: number;
      while ((end = tail.indexOf('\n')) !== -1) {
        signal?.throwIfAborted();
        const line = tail.slice(0, end);
        tail = tail.slice(end + 1);
        if (!line) continue;
        let bytes = Buffer.byteLength(line) + 1;
        if (bytes > budget.remaining) {
          budget.truncated = true;
          return output.join('');
        }
        const record = parseRecord(line);
        let text = line;
        if (record.payload && budget.resolvePayloads !== false) {
          if (record.payload.bytes <= budget.remaining) {
            const event = await restoreAgentEvent(callDirectory, record);
            signal?.throwIfAborted();
            const expanded = JSON.stringify({ ...record, event });
            const size = Buffer.byteLength(expanded) + 1;
            if (size <= budget.remaining) {
              text = expanded;
              bytes = size;
            }
          }
          if (text === line) budget.truncated = true;
        }
        output.push(text + '\n');
        budget.remaining -= bytes;
      }
      if (Buffer.byteLength(tail) > budget.remaining) {
        budget.truncated = true;
        break;
      }
    }
    return output.join('');
  } finally {
    stream.destroy();
    await file.close();
  }
}
