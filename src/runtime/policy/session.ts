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

import type { FactStore, JsonObject } from '../../contracts/index.js';
import type { JsonValue } from '../../contracts/json.js';
import { digest, object, string, strings } from '../../shared/json.js';

export type SessionCommand =
  | { action: 'start'; id: string }
  | { action: 'end' }
  | { action: 'write'; id: string; text: string; refs: string[] };

export function sessionId(value: unknown): string {
  const id = string(value);
  if (
    !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(id) ||
    /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(id)
  )
    throw new Error('Invalid Session identifier: ' + id);
  return id;
}

export function sessionCommand(
  binding: string,
  input: JsonValue,
): SessionCommand | undefined {
  // @ is outside the Policy binding alphabet.
  switch (binding) {
    case '@session.start':
      return { action: 'start', id: sessionId(input) };
    case '@session.end':
      if (input !== null) throw new Error('Unexpected session.end argument');
      return { action: 'end' };
    case '@memory.write': {
      const note = object(input);
      if (Object.keys(note).some((k) => !['id', 'text', 'refs'].includes(k)))
        throw new Error('Unexpected PolicyMemory field');
      const text = string(note.text);
      if (!text.trim() || text.length > 4096)
        throw new Error('Invalid PolicyMemory text');
      const refs = strings(note.refs ?? []);
      if (
        refs.some((r) => !/^(?:candidate|measurement)-[a-zA-Z0-9_-]+$/.test(r))
      )
        throw new Error('Expected candidate or measurement references');
      return { action: 'write', id: sessionId(note.id), text, refs };
    }
  }
}

/** One execution owns this cursor. A saved Session ID can be resumed explicitly. */
export class PolicySessions {
  current = 'default';
  private readonly used = new Set(['default']);
  private readonly notes = new Map<string, string>();

  constructor(
    private readonly save?: (
      id: string,
      command: SessionCommand,
      slot: string,
    ) => Promise<void>,
  ) {}

  /** The durable head decides completion even if writing the Session index was interrupted. */
  async recover(facts: FactStore, last?: JsonValue): Promise<void> {
    const closed = last ? object(last) : undefined;
    const attempts = await facts.list('strategy-attempts');
    for (const row of attempts) {
      if (row.attempt === closed?.attempt) {
        const id = sessionId(row.id);
        if (id !== closed?.id)
          throw new Error('Saved Session attempt identity mismatch');
        await this.save?.(id, { action: 'end' }, id + '/end');
        if (row.status !== 'completed') await persist(row, 'completed');
      } else if (row.status === 'running') await persist(row, 'interrupted');
    }
    async function persist(row: JsonObject, status: string) {
      await facts.write('strategy-attempts', string(row.attempt), {
        ...row,
        status,
      });
    }
  }
  async apply(
    command: SessionCommand,
    slot: string,
    resuming: boolean,
  ): Promise<void> {
    switch (command.action) {
      case 'start': {
        if (this.current !== 'default') throw new Error('Cannot nest Sessions');
        const key = command.id.toLowerCase();
        if (!resuming && this.used.has(key))
          throw new Error('Session already exists: ' + command.id);
        this.used.add(key);
        this.current = command.id;
        break;
      }
      case 'end':
        if (this.current === 'default') throw new Error('No open Session');
        break;
      case 'write': {
        const id = this.current + '/' + command.id;
        const prior = this.notes.get(id);
        const hash = digest(command);
        if (prior && prior !== hash)
          throw new Error('Conflicting PolicyMemory note: ' + id);
        this.notes.set(id, hash);
        break;
      }
    }
    if (!resuming) await this.save?.(this.current, command, slot);
    if (command.action === 'end') this.current = 'default';
  }
}
