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
  renameSync,
  rmSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  linkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lockSync } from 'proper-lockfile';
import type { JsonObject } from '../../contracts/json.js';
import type {
  Experience,
  ExperienceDetail,
  MemoryMaterial,
  MemoryCandidateLink,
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
  topicKey,
  readTopic,
} from '../../shared/experience.js';
import {
  canonical,
  digest,
  object,
  string,
  strings,
} from '../../shared/json.js';

import { candidateLinks } from './memory-candidates.js';
import { searchExperiences, summaryOf } from './experience-search.js';

export interface LibraryState {
  topics: Experience[];
  categories: string[];
}
export interface LibraryHead {
  version: string | null;
  receipts: JsonObject;
  /** Project-chosen headings may be shown even when no findings are visible. */
  initialCategories?: string[];
}

interface LibraryOperation {
  id: string;
  request: string;
  expected: string | null;
}

export function readTopics(raw: unknown): Experience[] {
  if (!Array.isArray(raw)) throw new Error('Expected a list of Memory topics');
  const items = raw.map((value) => {
    const { id, observations, ...topic } = fields(value, [
      'id',
      'category',
      'summary',
      'topic',
      'keywords',
      'observations',
    ]);
    return {
      id: nonempty(id, 'Topic ID'),
      ...readTopic(topic),
      observations: readFindings(observations),
    };
  });
  validateTopics(items);
  return items;
}
function validateId(id: string): void {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(id) ||
    /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(id)
  )
    throw new Error('Invalid Memory ID: ' + id);
}
export function validateTopics(items: Experience[]): void {
  const ids = new Set<string>(),
    names = new Set<string>(),
    observations = new Set<string>();
  for (const item of items) {
    validateId(item.id);
    if (ids.has(topicKey(item.id))) throw new Error('Duplicate experience ID.');
    ids.add(topicKey(item.id));
    const key = topicKey(item.topic);
    if (names.has(key)) throw new Error('Duplicate topic: ' + item.topic);
    names.add(key);
    if (!item.observations.length)
      throw new Error('A topic needs at least one finding.');
    for (const obs of item.observations) {
      validateId(obs.id);
      if (observations.has(obs.id))
        throw new Error(
          'Duplicate observation ID or conflicting owner: ' + obs.id,
        );
      observations.add(obs.id);
    }
  }
}
export function topicEvidence(topic: Experience): Map<string, string> {
  const evidence = new Map<string, string>();
  for (const ref of new Set(
    topic.observations.flatMap((item) => item.evidence ?? []),
  ))
    evidence.set(ref, 'E' + String(evidence.size + 1).padStart(2, '0'));
  return evidence;
}
function cell(value: string): string {
  return value.replace(/\s+/g, ' ').replaceAll('|', '\\|').trim();
}
export function topicCategory(topic: Experience): string {
  return topic.category ?? 'General';
}
export function globalIndex(library: string, state: LibraryState): string {
  const lines = ['# ' + cell(library) + ' Global Memory'];
  for (const category of new Set([
    ...state.categories,
    ...state.topics.map(topicCategory),
  ])) {
    lines.push(
      '',
      '## ' + cell(category),
      '',
      '| ID | Topic | Summary |',
      '| --- | --- | --- |',
    );
    for (const item of state.topics.filter(
      (item) => topicCategory(item) === category,
    ))
      lines.push(
        '| ' +
          [item.id, item.topic, summaryOf(item)].map(cell).join(' | ') +
          ' |',
      );
  }
  return lines.join('\n') + '\n';
}
function topicFile(topic: Experience): string {
  const lines = [
    '# ' + topic.id + ' ' + cell(topic.topic),
    '',
    summaryOf(topic),
    '',
    'Keywords: ' + (topic.keywords ?? []).map(cell).join(', '),
    '',
    '## Findings',
  ];
  const evidence = topicEvidence(topic);
  for (const item of topic.observations) {
    lines.push('', '### ' + item.id + ' ' + cell(item.finding));
    if (item.conditions)
      lines.push('', 'Conditions: ' + canonical(item.conditions));
    if (item.advice) lines.push('', 'Advice: ' + cell(item.advice));
    if (item.evidence)
      lines.push(
        '',
        'Evidence: ' + item.evidence.map((ref) => evidence.get(ref)).join(', '),
      );
  }
  if (evidence.size)
    lines.push(
      '',
      '## Evidence',
      ...[...evidence].map(([ref, id]) => '- ' + id + ' · ' + ref),
    );
  return lines.join('\n') + '\n';
}
function file(path: string): string {
  return readFileSync(checked(path), 'utf8');
}
function verifyFile(path: string, text: string): void {
  if (file(path) !== text)
    throw new Error(
      'Memory file does not match its published version: ' + path,
    );
}
function write(path: string, text: string): void {
  writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
}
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
  const item = fields(raw, ['name', 'view', 'text', 'source']);
  const view = runtimeEvolutionEvidenceViews.find((v) => v === item.view);
  if (!view || typeof item.text !== 'string')
    throw new Error('Invalid material view or text.');
  const material = {
    name: nonempty(item.name, 'Material name'),
    view,
    ...(item.source !== undefined ? { source: object(item.source) } : {}),
    text: item.text,
  };
  if (digest(material) !== ref)
    throw new Error('Material content hash mismatch: ' + ref);
  return material;
}

export class ExperienceLibrary {
  readonly name: string;
  readonly root: string;
  private readonly parent: string;
  constructor(directory: string, name?: string) {
    this.name = libraryName(name);
    this.parent = checked(join(directory, 'memory'));
    this.root = checked(join(this.parent, this.name));
  }
  path(child: 'shared' | 'evidence' | 'versions' | 'HEAD.json'): string {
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

  head(): LibraryHead {
    const path = this.path('HEAD.json');
    if (!lstatSync(path, { throwIfNoEntry: false }))
      return { version: null, receipts: {} };
    const raw = object(JSON.parse(file(path)));
    return {
      version: string(raw.version),
      receipts: object(raw.receipts),
      ...(raw.initialCategories !== undefined
        ? { initialCategories: strings(raw.initialCategories) }
        : {}),
    };
  }
  snapshot(version: string | null = this.head().version): LibraryState {
    if (version === null) return { topics: [], categories: [] };
    if (!/^[a-f0-9]{64}$/.test(version))
      throw new Error('Invalid Global Memory version');
    const root = checked(join(this.path('versions'), version));
    const raw = object(JSON.parse(file(join(root, 'manifest.json'))));
    const state = {
      topics: readTopics(raw.topics),
      categories: strings(raw.categories),
    };
    const sources = object(JSON.parse(file(join(root, 'sources.json'))));
    if (digest({ library: this.name, ...state, sources }) !== version)
      throw new Error('Global Memory version mismatch');
    verifyFile(join(root, 'index.md'), globalIndex(this.name, state));
    const topics = checked(join(root, 'topics'));
    for (const topic of state.topics)
      verifyFile(join(topics, topic.id + '.md'), topicFile(topic));
    return state;
  }
  read<T>(run: (state: LibraryState) => T): T | undefined {
    const version = this.head().version;
    return version ? run(this.snapshot(version)) : undefined;
  }
  /** Seed a new project once, including when two initializers race. */
  initialize(categories: readonly string[]): boolean {
    if (!categories.length)
      throw new Error('Provide at least one Memory category');
    return this.update((state, head) => {
      if (head.version !== null) return false;
      state.categories = [...categories];
      head.initialCategories = state.categories;
      return true;
    });
  }
  write<T>(run: (state: LibraryState) => T, operation?: LibraryOperation): T {
    return this.update((state) => run(state), operation);
  }
  /** No await inside this lock. The single rename publishes content and the exact operation receipt together. */
  private update<T>(
    run: (state: LibraryState, head: LibraryHead) => T,
    operation?: LibraryOperation,
  ): T {
    mkdirSync(checked(this.root), { recursive: true });
    const release = lockSync(join(this.root, '.global'), { realpath: false });
    try {
      const head = this.head();
      if (
        operation &&
        (head.version !== operation.expected ||
          Object.hasOwn(head.receipts, operation.id))
      )
        throw new Error(
          'Global Memory changed. Reconcile the operation receipt before publishing.',
        );
      const state = this.snapshot(head.version);
      const before = digest(state);
      const result = run(state, head);
      if (result instanceof Promise)
        throw new Error('Global Memory writes must be synchronous.');
      state.topics = readTopics(state.topics).sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      if (
        new Set(state.categories.map(topicKey)).size !==
          state.categories.length ||
        state.categories.some((c) => !c.trim() || /[\r\n]/.test(c))
      )
        throw new Error('Invalid or duplicate Memory category');
      if (before === digest(state) && !operation) return result;
      const sources: JsonObject = {};
      for (const topic of state.topics)
        for (const [ref, id] of topicEvidence(topic)) {
          const material = this.material(ref);
          sources[topic.id + '/' + id] = { ...material.source, ref };
        }
      const version = digest({ library: this.name, ...state, sources });
      const versions = this.path('versions');
      const target = checked(join(versions, version));
      if (!lstatSync(target, { throwIfNoEntry: false })) {
        const temporary = join(versions, '.' + randomUUID());
        mkdirSync(join(temporary, 'topics'), { recursive: true });
        try {
          write(join(temporary, 'manifest.json'), canonical(state));
          write(join(temporary, 'sources.json'), canonical(sources));
          write(join(temporary, 'index.md'), globalIndex(this.name, state));
          for (const topic of state.topics)
            write(
              join(temporary, 'topics', topic.id + '.md'),
              topicFile(topic),
            );
          renameSync(temporary, target);
        } finally {
          rmSync(temporary, { recursive: true, force: true });
        }
      }
      this.snapshot(version);
      if (operation)
        head.receipts[operation.id] = { request: operation.request, version };
      const path = this.path('HEAD.json');
      const temp = path + '.' + randomUUID() + '.tmp';
      try {
        write(temp, canonical({ ...head, version }));
        renameSync(temp, path);
      } finally {
        rmSync(temp, { force: true });
      }
      return result;
    } finally {
      release();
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
  /** Publish immutable evidence before a version commit. Only reachable files travel with the library. */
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
    db: LibraryState,
    id: string,
    view: RuntimeEvolutionEvidenceView = 'training',
    publicReadOnly = false,
  ): ExperienceDetail | null {
    const item = readExperience(db, id);
    if (!item) return null;
    const names: Record<string, string> = {};
    const links: MemoryCandidateLink[] = [];
    for (const observation of item.observations) {
      if (publicReadOnly) {
        delete observation.evidence;
        continue;
      }
      for (const ref of observation.evidence ?? []) {
        if (Object.hasOwn(names, ref)) continue;
        if (!lstatSync(this.materialPath(ref), { throwIfNoEntry: false })) {
          names[ref] = 'Evidence unavailable';
          continue;
        }
        const material = this.material(ref);
        if (materialVisible(view, material)) {
          names[ref] = material.name;
          links.push(...candidateLinks(material, ref));
        } else names[ref] = 'Restricted material';
      }
    }
    return {
      ...item,
      materialNames: names,
      ...(links.length ? { candidateLinks: links } : {}),
    };
  }
}
export function readExperience(
  state: LibraryState,
  id: string,
): Experience | undefined {
  return structuredClone(state.topics.find((t) => t.id === id));
}
export function allExperiences(state: LibraryState): Experience[] {
  return structuredClone(state.topics);
}
export function saveExperiences(
  state: LibraryState,
  before: Experience[],
  after: Experience[],
): void {
  const replaced = new Set(before.map((item) => item.id));
  state.topics = [
    ...state.topics.filter((item) => !replaced.has(item.id)),
    ...after,
  ];
  validateTopics(state.topics);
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
      const totals = {
        topics: db.topics.length,
        findings: db.topics.reduce((n, t) => n + t.observations.length, 0),
      };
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
