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

import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  linkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Experience,
  ExperienceDetail,
  MemoryMaterial,
  MemoryPage,
  MemoryQuery,
} from '../../contracts/models/experience.js';
import {
  runtimeEvolutionEvidenceViews,
  type RuntimeEvolutionEvidenceView,
} from '../../contracts/runtime-evolution.js';
import {
  fields,
  libraryName,
  nonempty,
  readFindings,
  readTopic,
} from '../../shared/experience.js';
import { canonical, digest } from '../../shared/json.js';
import {
  indexExperience,
  searchExperiences,
  searchSchema,
} from './experience-search.js';

const schema = `
  CREATE TABLE experiment_records (
    origin TEXT NOT NULL, callId TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'processed')),
    PRIMARY KEY (origin, callId)
  );
  CREATE INDEX pending_calls ON experiment_records (origin, callId) WHERE status='pending';
  CREATE TABLE experiences (
    id TEXT PRIMARY KEY NOT NULL, topic TEXT NOT NULL UNIQUE COLLATE NOCASE,
    keywords TEXT, observations TEXT NOT NULL CHECK(json_array_length(observations) > 0)
  );
  CREATE TABLE experience_relations (
    sourceId TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
    "to" TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
    reason TEXT NOT NULL, PRIMARY KEY (sourceId, "to"), CHECK(sourceId <> "to")
  );
  CREATE INDEX incoming_relations ON experience_relations ("to");
`;

function checked(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error('Memory storage must be inside the project.');
  return path;
}

/** Reading under execution must also reject scoring content from imported or earlier records. */
export function containsFeedback(text: string): boolean {
  return /\b(?:grading|grader|verdict|scores?|judg(?:e|e?ment)|metrics?|rewards?|passed|feedback|correctness|accuracy|selectedValue|incumbentValue|candidateValue|evaluationFeedback|trainingSummary|answerKey|groundTruth)\b|(?:score|reward|metric|verdict|judg(?:e|e?ment))[_A-Z][\w]*["']?\s*[:=]|评分|判题|正确率/i.test(
    text,
  );
}
export function materialVisible(
  view: RuntimeEvolutionEvidenceView,
  material: MemoryMaterial,
): boolean {
  return (
    view === 'training' ||
    (view === material.view &&
      (view !== 'execution' || !containsFeedback(material.text)))
  );
}
export function verifyMaterial(ref: string, raw: unknown): MemoryMaterial {
  const item = fields(raw, ['name', 'view', 'text']);
  const view = runtimeEvolutionEvidenceViews.find((v) => v === item.view);
  if (!view || typeof item.text !== 'string')
    throw new Error('Invalid material view or text.');
  const material = {
    name: nonempty(item.name, 'Material name'),
    view,
    text: item.text,
  };
  if (digest(material) !== ref)
    throw new Error('Material content hash mismatch: ' + ref);
  return material;
}

/** Library handles own paths only. No database or lock is held across an await. */
export class ExperienceLibrary {
  readonly name: string;
  readonly root: string;
  private readonly parent: string;
  constructor(directory: string, name?: string) {
    this.name = libraryName(name);
    this.parent = checked(join(directory, 'memory'));
    this.root = checked(join(this.parent, this.name));
  }
  path(child: 'shared' | 'evidence' | 'memory.sqlite'): string {
    checked(this.parent);
    return checked(join(checked(this.root), child));
  }
  list(): string[] {
    if (!lstatSync(checked(this.parent), { throwIfNoEntry: false }))
      return ['default'];
    const names = readdirSync(this.parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    return [...new Set(['default', ...names.sort()])];
  }
  read<T>(run: (db: DatabaseSync) => T): T | undefined {
    const path = this.path('memory.sqlite');
    if (!lstatSync(path, { throwIfNoEntry: false })?.size) return undefined;
    return this.transaction(path, false, run);
  }
  write<T>(run: (db: DatabaseSync) => T): T {
    const path = this.path('memory.sqlite');
    mkdirSync(this.root, { recursive: true });
    return this.transaction(path, true, run);
  }
  private transaction<T>(
    path: string,
    write: boolean,
    run: (db: DatabaseSync) => T,
  ): T {
    const db = new DatabaseSync(path, { readOnly: !write, timeout: 5000 });
    try {
      db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      if (write && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
        db.exec(schema + searchSchema);
      const result = run(db);
      db.exec('COMMIT');
      return result;
    } finally {
      db.close();
    }
  }
  private materialPath(ref: string): string {
    if (!/^[a-f0-9]{64}$/.test(ref))
      throw new Error('Invalid material reference.');
    return checked(join(this.path('evidence'), ref + '.json'));
  }
  material(ref: string): MemoryMaterial {
    const path = this.materialPath(ref);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
      throw new Error('Missing material: ' + ref);
    return verifyMaterial(ref, JSON.parse(readFileSync(path, 'utf8')));
  }
  /** Publish immutable evidence before a graph commit. Only reachable files travel with the graph. */
  saveMaterial(value: MemoryMaterial, maxBytes?: number): string {
    const bytes = canonical(value);
    const ref = digest(value);
    const path = this.materialPath(ref);
    if (lstatSync(path, { throwIfNoEntry: false })) {
      this.material(ref);
      return ref;
    }
    if (maxBytes !== undefined && Buffer.byteLength(bytes) > maxBytes)
      throw new Error('Material exceeds evidence.maxMaterialBytes: ' + ref);
    mkdirSync(this.path('evidence'), { recursive: true });
    const temp = path + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    try {
      linkSync(temp, path);
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'EEXIST')
      )
        throw error;
      this.material(ref);
    } finally {
      unlinkSync(temp);
    }
    return ref;
  }
  detail(
    db: DatabaseSync,
    id: string,
    view: RuntimeEvolutionEvidenceView = 'training',
    publicReadOnly = false,
  ): ExperienceDetail | null {
    const item = readExperience(db, id);
    if (!item) return null;
    const names: Record<string, string> = {};
    for (const observation of item.observations) {
      if (publicReadOnly) {
        delete observation.evidence;
        continue;
      }
      for (const ref of observation.evidence ?? []) {
        if (Object.hasOwn(names, ref)) continue;
        const material = this.material(ref);
        names[ref] = materialVisible(view, material)
          ? material.name
          : 'Restricted material';
      }
    }
    const topic = db.prepare('SELECT topic FROM experiences WHERE id=?');
    return {
      ...item,
      materialNames: names,
      relations: item.relations.map((link) => ({
        ...link,
        topic: String(topic.get(link.to)!.topic),
      })),
      incoming: incomingRelations(db, id),
    };
  }
}

export function incomingRelations(
  db: DatabaseSync,
  id: string,
): ExperienceDetail['incoming'] {
  return db
    .prepare(
      'SELECT sourceId, topic, reason FROM experience_relations JOIN experiences ON id=sourceId WHERE "to"=? ORDER BY sourceId',
    )
    .all(id)
    .map((row) => ({
      sourceId: String(row.sourceId),
      topic: String(row.topic),
      reason: String(row.reason),
    }));
}
export function readExperience(
  db: DatabaseSync,
  id: string,
): Experience | null {
  const row = db
    .prepare('SELECT topic,keywords,observations FROM experiences WHERE id=?')
    .get(id);
  if (!row) return null;
  return {
    id,
    ...readTopic({
      topic: row.topic,
      keywords:
        row.keywords === null
          ? []
          : JSON.parse(nonempty(row.keywords, 'Aliases')),
    }),
    observations: readFindings(
      JSON.parse(nonempty(row.observations, 'Observations')),
    ),
    relations: db
      .prepare(
        'SELECT "to",reason FROM experience_relations WHERE sourceId=? ORDER BY "to"',
      )
      .all(id)
      .map((link) => ({ to: String(link.to), reason: String(link.reason) })),
  };
}

export function allExperiences(db: DatabaseSync): Experience[] {
  return db
    .prepare('SELECT id FROM experiences ORDER BY id')
    .all()
    .map((row) => readExperience(db, String(row.id))!);
}

/** Reconcile just the changed nodes and their outbound edges in the caller's transaction. */
export function saveExperiences(
  db: DatabaseSync,
  before: Experience[],
  after: Experience[],
): void {
  const prev = new Map(before.map((item) => [item.id, item]));
  const next = new Map(after.map((item) => [item.id, item]));
  const changed = [...new Set([...prev.keys(), ...next.keys()])].filter(
    (id) => canonical(prev.get(id) ?? null) !== canonical(next.get(id) ?? null),
  );
  const drop = db.prepare('DELETE FROM experiences WHERE id=?');
  const clear = db.prepare('DELETE FROM experience_relations WHERE sourceId=?');
  const put =
    db.prepare(`INSERT INTO experiences(id,topic,keywords,observations) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET topic=excluded.topic,keywords=excluded.keywords,observations=excluded.observations`);
  const link = db.prepare(
    'INSERT INTO experience_relations(sourceId,"to",reason) VALUES(?,?,?)',
  );
  for (const id of changed) {
    const old = prev.get(id),
      item = next.get(id);
    if (!item) drop.run(id);
    else if (old) {
      clear.run(id);
      // A single transaction may exchange names of two existing topics.
      if (old.topic !== item.topic)
        db.prepare('UPDATE experiences SET topic=? WHERE id=?').run(
          randomUUID(),
          id,
        );
    }
  }
  for (const id of changed) {
    const item = next.get(id);
    if (item)
      put.run(
        id,
        item.topic,
        item.keywords ? JSON.stringify(item.keywords) : null,
        JSON.stringify(item.observations),
      );
    indexExperience(db, prev.get(id), item);
  }
  for (const id of changed)
    for (const edge of next.get(id)?.relations ?? [])
      link.run(id, edge.to, edge.reason);
}

export function browseLibrary(
  directory: string,
  query: MemoryQuery,
  writable: boolean,
): MemoryPage {
  const lib = new ExperienceLibrary(directory, query.library);
  const page = { library: lib.name, libraries: lib.list(), writable };
  return (
    lib.read((db) => {
      const offset = query.offset ?? 0;
      const totals = db
        .prepare(
          'SELECT count(*) AS topics, coalesce(sum(json_array_length(observations)),0) AS findings FROM experiences',
        )
        .get()!;
      const results = searchExperiences(db, query.q, offset, query.selected);
      const id = query.selected ?? results.items[0]?.id;
      const end = offset + results.items.length;
      return {
        ...page,
        ...results,
        total: Number(totals.topics),
        findings: Number(totals.findings),
        nextOffset: end < results.matches ? end : null,
        detail: id ? lib.detail(db, id, 'training', !writable) : null,
      };
    }) ?? {
      ...page,
      total: 0,
      findings: 0,
      matches: 0,
      nextOffset: null,
      items: [],
      matchedIds: [],
      detail: null,
    }
  );
}
