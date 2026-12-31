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

import { join } from 'node:path';
import { readdir, stat } from 'node:fs/promises';
import type { FactStore, JsonObject } from '../../contracts/index.js';
import { canonical, digest, object, string } from '../../shared/json.js';
import {
  sessionId,
  SessionWriteUncertain,
  type SessionCommand,
} from '../policy/session.js';
import { absent } from './history.js';
import { atomic, atomicText, safeId } from './index.js';
import { memoryLock, readRecord } from './memory-files.js';

export type SessionNote = {
  source:
    | 'PolicyMemory'
    | 'AgentMemory'
    | 'ReflectionMemory'
    | 'WatchDogMemory';
  noteId: string;
  text: string;
  refs: JsonObject[];
  owner?: string;
  policySources?: string[];
};
export type Entry = {
  id: string;
  ref: JsonObject;
  links: string[];
  data: JsonObject;
};
export type Session = {
  id: string;
  entries: Map<string, Entry>;
  status: string;
};

export function callReference(call: JsonObject): JsonObject {
  return {
    type: 'call',
    callId: string(call.callId),
    ...(call.attemptId ? { attemptId: string(call.attemptId) } : {}),
  };
}
export function factReference(ref: string): JsonObject {
  if (ref.startsWith('candidate-'))
    return { type: 'candidate', candidateRef: ref };
  if (ref.startsWith('measurement-'))
    return { type: 'measurement', measurementRef: ref };
  throw new Error('Unsupported Session reference');
}

const prefix: Record<string, string> = {
  candidate: 'C',
  measurement: 'M',
  revision: 'R',
  incident: 'W',
  PolicyMemory: 'K',
  AgentMemory: 'A',
  ReflectionMemory: 'R',
  WatchDogMemory: 'W',
};
function letter(ref: JsonObject, data: JsonObject): string {
  if (ref.type === 'call') {
    const name = String(data.contractId ?? '') + ' ' + String(data.bindingId);
    if (/propos/i.test(name)) return 'P';
    if (/evaluator|bench/i.test(name)) return 'E';
    if (/selector/i.test(name)) return 'S';
    return 'L';
  }
  return string(prefix[string(ref.source ?? ref.type)]);
}
function cell(value: unknown): string {
  return String(value ?? '')
    .replaceAll('|', '\\|')
    .replace(/\s+/g, ' ')
    .trim();
}

export function renderIndex(
  experimentId: string,
  id: string,
  entries: Entry[],
): string {
  const rows = [
    '# ' + cell(experimentId) + ' / ' + cell(id),
    '',
    '| ID | bindingId | path | callStatus | inputRefs | outputRefs |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  const notes: string[] = [];
  for (const entry of entries) {
    const { data, links } = entry;
    if (entry.ref.type === 'call') {
      const n = Number(data.inputCount);
      rows.push(
        '| ' +
          [
            entry.id,
            data.bindingId,
            data.path,
            data.callStatus,
            links.slice(0, n).join(', ') || '—',
            links.slice(n).join(', ') || '—',
          ]
            .map(cell)
            .join(' | ') +
          ' |',
      );
    } else if (data.source) {
      notes.push(
        '| ' +
          [
            data.source,
            entry.id,
            links.join(', ') || '—',
            String(data.text ?? '')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 340),
          ]
            .map(cell)
            .join(' | ') +
          ' |',
      );
    }
  }
  if (notes.length)
    rows.push(
      '',
      '| Source | ID | References | Preview |',
      '| --- | --- | --- | --- |',
      ...notes,
    );
  return rows.join('\n') + '\n';
}

export type SessionRow = {
  ref: JsonObject;
  data: JsonObject;
  links: JsonObject[];
};

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}

/** The journal owns facts. refs.json is the durable, append-only mapping. The Markdown and JSONL files are rebuildable projections. */
export class SessionStore {
  readonly directory: string;
  constructor(
    directory: string,
    readonly experimentId: string,
  ) {
    this.directory = join(
      directory,
      'experiments',
      safeId(experimentId),
      'memory',
      'sessions',
    );
  }
  async control(
    facts: FactStore,
    id: string,
    command: SessionCommand,
    slot: string,
  ): Promise<void> {
    if (command.action === 'write') {
      for (const ref of command.refs) {
        const row = await facts.read(
          ref.startsWith('candidate-') ? 'candidates' : 'measurements',
          safeId(ref),
        );
        if (row.ref !== ref || row.experimentId !== this.experimentId)
          throw new Error('Foreign PolicyMemory reference');
      }
      await this.note(id, {
        source: 'PolicyMemory',
        noteId: command.id,
        text: command.text,
        refs: command.refs.map(factReference),
        policySources: command.policySources ?? [],
      });
      return;
    }
    await memoryLock(this.directory, async (check) => {
      const file = join(this.directory, sessionId(id), 'session.json');
      const previous = await readRecord(file);
      if (previous?.[command.action] === slot) return;
      if (
        command.action === 'start'
          ? !!previous
          : !previous?.start || !!previous.end
      )
        throw new Error('Conflicting Session boundary: ' + id);
      check();
      await atomic(file, { ...previous, [command.action]: slot });
    });
  }
  async note(id: string, note: SessionNote): Promise<void> {
    const file = join(
      this.directory,
      sessionId(id),
      'notes',
      digest([note.source, note.noteId]) + '.json',
    );
    let publishing = false;
    try {
      await memoryLock(this.directory, async (check) => {
        const previous = await readRecord(file);
        if (previous) {
          // A repeat after more calls must preserve the original visibility boundary.
          const { policySources: _old, ...saved } = previous;
          const { policySources: _current, ...requested } = note;
          if (digest(saved) !== digest(requested))
            throw new Error(
              'Conflicting ' + note.source + ' note: ' + note.noteId,
            );
          return;
        }
        check();
        publishing = true;
        await atomic(file, note);
      });
    } catch (cause) {
      if (!publishing) throw cause;
      // The immutable note is its own receipt. A different body or a different
      // source boundary cannot confirm this write after a lost acknowledgement.
      const message = 'Unconfirmed Session note: ' + note.noteId;
      let receipt;
      try {
        receipt = await readRecord(file);
      } catch (error) {
        throw new SessionWriteUncertain(message, { cause: error });
      }
      if (!receipt || digest(receipt) !== digest(note))
        throw new SessionWriteUncertain(message, { cause });
    }
  }

  async refresh(
    groups: Map<string, SessionRow[]>,
    state = 'open',
    pinnedNotes?: Set<string>,
  ): Promise<Map<string, Session>> {
    return memoryLock(this.directory, async (check) => {
      const result = new Map<string, Session>();
      for (const dir of await readdir(this.directory, {
        withFileTypes: true,
      })) {
        if (
          dir.isDirectory() &&
          !dir.name.startsWith('.') &&
          !groups.has(dir.name)
        )
          groups.set(sessionId(dir.name), []);
      }
      for (const [id, rows] of groups) {
        const dir = join(this.directory, sessionId(id));
        const boundary = await readRecord(join(dir, 'session.json'));
        const notes = join(dir, 'notes');
        if (await exists(notes)) {
          for (const name of (await readdir(notes)).sort()) {
            if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
            if (pinnedNotes && !pinnedNotes.has(id + '/' + name)) continue;
            const note = await readRecord(join(notes, name));
            if (
              !note ||
              digest([note.source, note.noteId]) + '.json' !== name ||
              !Array.isArray(note.refs)
            )
              throw new Error('Invalid Session note');
            rows.push({
              ref: {
                type: 'note',
                source: string(note.source),
                noteId: string(note.noteId),
              },
              data: note,
              links: note.refs.map((r) => object(r)),
            });
          }
        }
        const path = join(dir, 'refs.json');
        const saved = await readRecord(path);
        if (
          !saved &&
          ((await exists(join(dir, 'index.md'))) ||
            (await exists(join(dir, 'calls.jsonl'))))
        )
          throw new Error('Session references unavailable: ' + id);
        if (
          saved &&
          (saved.experimentId !== this.experimentId ||
            saved.sessionId !== id ||
            saved.digest !== digest(saved.refs))
        )
          throw new Error('Invalid Session references: ' + id);
        const refs = object(saved?.refs ?? {});
        const byRef = new Map<string, string>();
        const counters = new Map<string, number>();
        for (const [key, ref] of Object.entries(refs)) {
          const identity = canonical(object(ref));
          if (!/^[A-Z][1-9]\d*$/.test(key) || byRef.has(identity))
            throw new Error('Ambiguous Session reference: ' + key);
          byRef.set(identity, key);
          const initial = key[0]!;
          counters.set(
            initial,
            Math.max(counters.get(initial) ?? 0, Number(key.slice(1))),
          );
        }
        const entries = new Map<string, Entry>();
        const add = (ref: JsonObject, data: JsonObject = {}): string => {
          const identity = canonical(ref);
          let key = byRef.get(identity);
          if (!key) {
            if (pinnedNotes)
              throw new Error('Historical Session references unavailable');
            const initial = letter(ref, data);
            const number = (counters.get(initial) ?? 0) + 1;
            counters.set(initial, number);
            key = initial + number;
            refs[key] = ref;
            byRef.set(identity, key);
          }
          if (!entries.has(key))
            entries.set(key, { id: key, ref, data, links: [] });
          return key;
        };
        for (const { ref, data } of rows) add(ref, data);
        for (const { ref, data, links } of rows) {
          const key = add(ref, data);
          entries.set(key, {
            id: key,
            ref,
            data,
            links: links.map((r) => add(r)),
          });
        }
        const status = boundary?.end ? 'closed' : state;
        result.set(id, { id, entries, status });
        if (pinnedNotes) continue;
        const lines = [...entries.values()]
          .filter((e) => e.ref.type === 'call')
          .map((e) => canonical(e));
        const markdown = renderIndex(this.experimentId, id, [
          ...entries.values(),
        ]);
        const content = digest([lines, markdown, status]);
        const info = {
          experimentId: this.experimentId,
          sessionId: id,
          refs,
          digest: digest(refs),
          status,
        };
        check();
        if (!saved || saved.digest !== info.digest || saved.status !== status)
          await atomic(path, info);
        const marker = join(dir, 'projection.json');
        if (
          (await readRecord(marker))?.content !== content ||
          !(await exists(join(dir, 'index.md'))) ||
          !(await exists(join(dir, 'calls.jsonl')))
        ) {
          await atomicText(
            join(dir, 'calls.jsonl'),
            lines.length ? lines.join('\n') + '\n' : '',
          );
          await atomicText(join(dir, 'index.md'), markdown);
          await atomic(marker, { content });
        }
      }
      return result;
    });
  }
}
