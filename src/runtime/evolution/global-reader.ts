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

import type { PublishToolFile } from '../services/agent-execution/tool-files.js';
import { join } from 'node:path';
import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import type {
  Experience,
  MemoryCandidateLink,
  Observation,
} from '../../contracts/models/experience.js';
import { validateMeasurement } from '../../contracts/models/measurement.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { sameCandidate, topicKey } from '../../shared/experience.js';
import {
  ExperienceLibrary,
  globalIndex,
  materialVisible,
  topicCategory,
  topicEvidence,
  type LibraryState,
} from '../storage/experience-library.js';
import { findingText, summaryOf } from '../storage/experience-search.js';
import {
  candidateLinks,
  candidateManifest,
  candidateSource,
} from '../storage/memory-candidates.js';
import { ExperimentStore } from '../storage/experiments.js';
import { atomic, safeId } from '../storage/index.js';
import { readRecord } from '../storage/memory-files.js';
import { MemoryHistory } from './memory-history.js';
import { materialText, memoryProjection } from './memory-visibility.js';
import { parseLockedConfig, type MemoryConfig } from './schema.js';
import { asObject } from './evidence-window.js';
import { SessionReader, excerpt, page } from './session-reader.js';

function pinPath(context: RuntimeContext, config: MemoryConfig): string {
  return join(
    context.dataDirectory,
    'experiments',
    safeId(context.experimentId),
    'memory',
    'pin-' + digest(config.library) + '.json',
  );
}

export function evidenceDataset(definition: JsonObject): JsonValue | undefined {
  const recipe = asObject(definition.recipe);
  const splits = asObject(asObject(recipe.evaluationProtocol).splits);
  return splits.train
    ? {
        trainTaskIds: splits.train,
        validationTaskIds: splits.validation ?? [],
        testTaskIds: splits.test ?? [],
      }
    : asObject(asObject(recipe.policy).config).dataset;
}

/** Bind historical reads only to this experiment's artifact namespace. */
export function savedContext(host: RuntimeContext, id: string): RuntimeContext {
  const files = new ExperimentStore(host.dataDirectory).forExperiment(id);
  return host.extend({
    experimentId: id,
    facts: files,
    artifacts: files.artifacts,
    async readMeasurement(ref) {
      const value = await files.read('measurements', safeId(ref));
      validateMeasurement(value);
      if (value.experimentId !== id || value.ref !== ref)
        throw new Error('Measurement ownership mismatch');
      return value;
    },
    async readCandidate(ref) {
      const value = await files.read('candidates', safeId(ref));
      if (value.experimentId !== id || value.ref !== ref)
        throw new Error('Candidate ownership mismatch');
      return {
        experimentId: id,
        ref,
        artifactRef: string(value.artifactRef),
        parentRef: value.parentRef === null ? null : string(value.parentRef),
      };
    },
  });
}

async function historical(
  context: RuntimeContext,
  config: MemoryConfig,
  id: string,
  pin?: JsonObject,
): Promise<SessionReader> {
  if (!config.history?.includes(id) || id === context.experimentId)
    throw new Error('Unauthorized Memory history');
  const source = savedContext(context, id);
  const record = await source.facts.read('experiments', id);
  if (
    record.id !== id ||
    !['succeeded', 'failed', 'cancelled', 'degraded'].includes(
      String(record.status),
    ) ||
    !record.finishedAt
  )
    throw new Error('History requires a finished experiment: ' + id);
  const definition = await source.facts.read('definitions', id);
  const original = definition.memory
    ? parseLockedConfig('memory', definition.memory)
    : undefined;
  const view = original?.evidenceView;
  if (view && view !== 'training' && view !== config.evidenceView)
    throw new Error('Historical evidence view exceeds its authorization');
  const history = new MemoryHistory(
    source,
    config,
    evidenceDataset(definition),
  );
  if (!original) return SessionReader.open(history, { pin });
  const permitted = await new MemoryHistory(
    source,
    original,
    evidenceDataset(definition),
  ).select('backfill');
  return SessionReader.open(history, { callIds: [...permitted.keys()], pin });
}

export async function pinMemory(
  context: RuntimeContext,
  config: MemoryConfig,
): Promise<JsonObject> {
  const path = pinPath(context, config);
  const previous = await readRecord(path);
  if (previous) {
    if (
      previous.library !== config.library ||
      previous.experimentId !== context.experimentId
    )
      throw new Error('Invalid Global Memory pin');
    return previous;
  }
  const lib = new ExperienceLibrary(context.dataDirectory, config.library);
  if (config.categories?.length && !lib.head().version)
    lib.write((state) => {
      if (!state.categories.length && !state.topics.length)
        state.categories = [...(config.categories ?? [])];
    });
  const { version, initialCategories } = lib.head();
  lib.snapshot(version);
  const history: JsonObject = {};
  for (const id of config.history ?? []) {
    const reader = await historical(context, config, id);
    history[id] = reader.pin();
  }
  const pin = {
    library: config.library,
    experimentId: context.experimentId,
    version,
    ...(initialCategories ? { initialCategories } : {}),
    history,
  };
  await atomic(path, pin);
  return pin;
}

function match(item: Observation, query: JsonObject): boolean {
  for (const field of [
    'model',
    'framework',
    'hardware',
    'dtype',
    'shape',
    'environment',
  ]) {
    if (query[field] === undefined) continue;
    const conditions = Object.entries(item.conditions ?? {});
    const value =
      field === 'environment'
        ? item.conditions
        : conditions.find(([key]) => topicKey(key) === field)?.[1];
    if (
      value === undefined ||
      !topicKey(JSON.stringify(value)).includes(topicKey(string(query[field])))
    )
      return false;
  }
  return query.findingId === undefined || item.id === query.findingId;
}

export class GlobalReader {
  readonly version: string | null;
  readonly lib: ExperienceLibrary;
  private readonly state: LibraryState;
  private readonly history = new Map<string, SessionReader>();
  private constructor(
    private readonly context: RuntimeContext,
    private readonly config: MemoryConfig,
    private readonly pin: JsonObject,
    version?: string | null,
  ) {
    this.lib = new ExperienceLibrary(context.dataDirectory, config.library);
    this.version =
      version === undefined
        ? pin.version === null
          ? null
          : string(pin.version)
        : version;
    this.state = this.lib.snapshot(this.version);
  }
  static async open(
    context: RuntimeContext,
    config: MemoryConfig,
    version?: string | null,
  ): Promise<GlobalReader> {
    return new GlobalReader(
      context,
      config,
      await pinMemory(context, config),
      version,
    );
  }
  private visible(item: Observation): boolean {
    if (
      digest(memoryProjection({ ...item }, this.config.evidenceView)) !==
      digest(item)
    )
      return false;
    if (this.config.evidenceView === 'training') return true;
    if (!item.evidence?.length) return false;
    return item.evidence.every((ref) =>
      materialVisible(this.config.evidenceView, this.lib.material(ref)),
    );
  }
  private select(input: JsonObject): Experience[] {
    const keyword = topicKey(String(input.keyword ?? ''));
    return this.state.topics.flatMap((original) => {
      if (input.topicId !== undefined && original.id !== input.topicId)
        return [];
      // A shared title or summary can reveal a hidden finding. Keep visible
      // evidence addressable by its original ID without using that metadata.
      const { observations: all, ...metadata } = original;
      const visible = all.filter((item) => this.visible(item));
      if (!visible.length) return [];
      const topic: Experience =
        visible.length !== all.length ||
        digest(memoryProjection(metadata, this.config.evidenceView)) !==
          digest(metadata)
          ? { id: original.id, topic: original.id, observations: visible }
          : original;
      if (
        (input.topic !== undefined &&
          ![topic.topic, ...(topic.keywords ?? [])].some((t) =>
            topicKey(t).includes(topicKey(string(input.topic))),
          )) ||
        (input.category !== undefined &&
          topicKey(topicCategory(topic)) !== topicKey(string(input.category)))
      )
        return [];
      const header = topicKey(
        [
          topic.topic,
          topic.category,
          topic.summary,
          ...(topic.keywords ?? []),
        ].join(' '),
      );
      const observations = topic.observations.filter(
        (item) =>
          match(item, input) &&
          (!keyword ||
            header.includes(keyword) ||
            topicKey(findingText(item)).includes(keyword)),
      );
      if (!observations.length) return [];
      return [{ ...topic, observations }];
    });
  }
  index(input: JsonObject): JsonObject {
    const { items, nextPage } = page(this.select(input), input, 20);
    const initialCategories = strings(this.pin.initialCategories ?? []);
    const categories = this.state.categories.filter(
      (c) =>
        (!input.category || topicKey(c) === topicKey(string(input.category))) &&
        memoryProjection(c, this.config.evidenceView) === c &&
        (this.config.evidenceView === 'training' ||
          initialCategories.includes(c) ||
          this.config.categories?.includes(c) ||
          items.some((t) => t.category === c)),
    );
    return {
      version: this.version,
      index: globalIndex(this.config.library, { topics: items, categories }),
      nextPage,
    };
  }
  private async content(
    ref: string,
    text: string,
    detail: JsonObject,
    input: JsonObject,
    publish?: PublishToolFile,
  ): Promise<JsonObject> {
    if (!input.file || !publish) return { ...detail, ...excerpt(text, input) };
    const bytes = Buffer.byteLength(text);
    if (
      bytes >
      Math.min(
        this.config.maxMaterialBytes,
        this.config.budget.evidenceBytes ?? Infinity,
        this.context.scope?.limits.evidenceBytes ?? Infinity,
      )
    )
      throw new Error(
        'Material exceeds the evidence budget. Read a page instead.',
      );
    return { ...detail, ref, bytes, path: await publish(ref, text) };
  }

  private links(topic: Experience): MemoryCandidateLink[] {
    if (this.config.evidenceView !== 'training') return [];
    const allowed = new Set(
      topic.observations.flatMap((item) => item.evidence ?? []),
    );
    const ids = topicEvidence(
      this.state.topics.find((t) => t.id === topic.id)!,
    );
    return [...allowed].flatMap((ref) =>
      candidateLinks(this.lib.material(ref), ids.get(ref)!),
    );
  }

  private async candidate(
    topic: Experience | undefined,
    input: JsonObject,
    publish?: PublishToolFile,
  ): Promise<JsonObject> {
    if (!topic || input.source === 'history')
      throw new Error('Specify a visible topicId for candidate evidence');
    const links = this.links(topic).filter(
      (link) =>
        link.candidateId === input.candidateId &&
        (input.sessionId === undefined || link.sessionId === input.sessionId) &&
        (input.experimentId === undefined ||
          link.experimentId === input.experimentId) &&
        (input.evidenceId === undefined ||
          link.evidenceId === input.evidenceId),
    );
    if (!links.length) throw new Error('Candidate evidence unavailable');
    const origin = links[0]!;
    const snapshots = new Set(
      links.flatMap((l) => (l.snapshot ? [l.snapshot] : [])),
    );
    if (
      links.some((link) => !sameCandidate(link, origin)) ||
      snapshots.size > 1
    ) {
      if (input.path || input.file)
        throw new Error('Ambiguous candidate. Select an evidenceId.');
      return {
        version: this.version,
        select: 'Specify an evidenceId to disambiguate this candidate.',
        ...page(
          links.map(({ snapshot: _, ...link }) => link),
          input,
        ),
      };
    }
    const detail = {
      version: this.version,
      topicId: topic.id,
      candidateId: origin.candidateId,
      sourceId: materialText(origin.sourceId),
      experimentId: materialText(origin.experimentId),
      sessionId: materialText(origin.sessionId),
      evidence: links.map(({ kind, evidenceId }) => ({ kind, evidenceId })),
    };
    const [ref] = snapshots;
    const snapshot = ref
      ? candidateManifest(this.lib.material(ref))
      : undefined;
    if (input.path !== undefined) {
      const file = snapshot?.files.find((f) => f.path === input.path);
      if (!file) throw new Error('Candidate file unavailable');
      const text = candidateSource(this.lib.material(file.ref));
      return this.content(
        file.ref,
        materialText(text),
        {
          ...detail,
          name: materialText(file.path),
          redacted: file.redacted ?? false,
        },
        input,
        publish,
      );
    }
    if (input.file) throw new Error('Specify path for a candidate file copy');
    return {
      ...detail,
      snapshot: snapshot?.mode ?? null,
      omitted: snapshot?.omitted ?? 0,
      ...page(
        (snapshot?.files ?? []).map(({ path, redacted }) => ({
          path: materialText(path),
          redacted: redacted ?? false,
        })),
        input,
        20,
      ),
    };
  }
  async query(
    input: JsonObject,
    publish?: PublishToolFile,
  ): Promise<JsonObject> {
    if (input.candidateId !== undefined)
      return this.candidate(
        this.select(input).find((t) => t.id === input.topicId),
        input,
        publish,
      );
    if (input.path !== undefined)
      throw new Error('Specify a candidateId for path');
    if (input.file && (!input.evidenceId || input.source === 'history'))
      throw new Error('Specify a topicId and evidenceId for file access');
    if (input.source === 'history') return this.raw(input);
    const topics = this.select(input);
    if (input.evidenceId !== undefined) {
      const topic = topics.find((item) => item.id === input.topicId);
      const ref =
        topic &&
        [
          ...topicEvidence(
            this.state.topics.find((item) => item.id === topic.id)!,
          ),
        ].find(([, id]) => id === input.evidenceId)?.[0];
      if (
        !ref ||
        !topic?.observations.some((item) => item.evidence?.includes(ref))
      )
        throw new Error('Evidence unavailable');
      const material = this.lib.material(ref);
      if (!materialVisible(this.config.evidenceView, material))
        throw new Error('Evidence unavailable');
      const text = materialText(material.text);
      const detail = {
        version: this.version,
        evidenceId: input.evidenceId!,
        name: materialText(material.name),
      };
      return this.content(
        ref,
        text,
        input.file && publish
          ? detail
          : {
              ...detail,
              source: memoryProjection(
                material.source ?? null,
                this.config.evidenceView,
              ),
            },
        input,
        publish,
      );
    }
    const items = topics.flatMap((topic) => {
      const ids = topicEvidence(
        this.state.topics.find((item) => item.id === topic.id)!,
      );
      return topic.observations.map((item) => ({
        topicId: topic.id,
        topic: topic.topic,
        category: topicCategory(topic),
        summary: summaryOf(topic),
        findingId: item.id,
        finding: input.findingId ? item.finding : item.finding.slice(0, 340),
        conditions: item.conditions ?? {},
        advice: item.advice ?? null,
        evidence: (item.evidence ?? []).map((ref) => ids.get(ref)!),
        ...(input.findingId
          ? {
              candidateLinks: this.links(topic).map(
                ({ snapshot, ...link }) => ({
                  ...link,
                  hasSnapshot: !!snapshot,
                }),
              ),
            }
          : {}),
      }));
    });
    const result = page(items, input, 5);
    if (
      this.config.history?.length &&
      this.config.evidenceView === 'training'
    ) {
      for (const item of result.items) {
        const topic = topics.find((t) => t.id === item.topicId)!;
        const finding = topic.observations.find(
          (f) => f.id === item.findingId,
        )!;
        const extra = new Map<string, JsonObject>();
        for (const ref of finding.evidence ?? []) {
          const source = this.lib.material(ref).source;
          if (
            typeof source?.experimentId !== 'string' ||
            !this.config.history.includes(source.experimentId)
          )
            continue;
          const reader = await this.past(source.experimentId);
          for (const record of reader.rechecks(source))
            extra.set(string(record.measurementRef), record);
        }
        if (extra.size)
          Object.assign(item, {
            pendingReview: true,
            newMeasurements: [...extra.values()].slice(0, 5),
            newMeasurementCount: extra.size,
          });
      }
    }
    return { version: this.version, ...result };
  }
  private async past(origin: string): Promise<SessionReader> {
    let reader = this.history.get(origin);
    if (!reader) {
      reader = await historical(
        this.context,
        this.config,
        origin,
        object(object(this.pin.history)[origin]),
      );
      this.history.set(origin, reader);
    }
    return reader;
  }
  private async raw(input: JsonObject): Promise<JsonObject> {
    const results: JsonObject[] = [];
    for (const origin of Object.keys(object(this.pin.history))) {
      if (
        (input.experimentId !== undefined && input.experimentId !== origin) ||
        !this.config.history?.includes(origin)
      )
        continue;
      const reader = await this.past(origin);
      if (input.id !== undefined) {
        if (!input.experimentId)
          throw new Error('Specify experimentId, sessionId and id');
        const detail = await reader.detail(input);
        return {
          experimentId: origin,
          source: detail.source ?? null,
          ...excerpt(detail.text, input),
        };
      }
      const { source: _source, ...filter } = input;
      for (let n = 1; ; n++) {
        const batch = reader.search({ ...filter, page: n });
        if (Array.isArray(batch.items))
          for (const item of batch.items)
            results.push({ experimentId: origin, ...object(item) });
        if (!batch.nextPage) break;
      }
    }
    return page(results, input);
  }
}
