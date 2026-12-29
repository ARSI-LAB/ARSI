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

import type { JsonObject, MemoryMaterial } from '../../contracts/index.js';
import { canonical, digest, object, string } from '../../shared/json.js';
import { evidenceReadLimit } from '../services/facts/evidence.js';
import type { CandidateManifest } from '../storage/memory-candidates.js';
import { candidateReader, textFile } from './candidate-evidence.js';
import { materialText } from './memory-visibility.js';
import type { SessionReader } from './session-reader.js';
import type { MemoryHistory } from './memory-history.js';

const sourceFile =
  /\.(?:pyi?|pyx|cpp|cc|cxx|c|cu|cuh|h|hpp|rs|go|java|scala|swift|kt|ts|tsx|[mc]?js|jsx|sh|bash|ps1|sql|lua|rb|md|patch|diff|cmake|html|css|vue|svelte)$/i;
const excluded =
  /(?:^|\/)(?:__pycache__|node_modules|data(?:sets?)?|checkpoints?|weights?|models?[-_]cache|caches?|logs?|artifacts?|outputs?|private|secrets?|credentials?|build|dist|target|vendor|runs?)(?:[./_-]|$)/i;

function eligible(path: string): boolean {
  return (
    !path.split('/').some((part) => part.startsWith('.')) &&
    !excluded.test(path) &&
    !/[\x00-\x1f:]/.test(path) &&
    path.length <= 512 &&
    materialText(path) === path &&
    (sourceFile.test(path) ||
      /(?:^|\/)(?:Makefile|CMakeLists\.txt|Dockerfile)$/i.test(path))
  );
}

// Derive labels from the authorized Session, never from free-form finding text.
// An evaluation may mention the incumbent as well as the measured candidate.
function subjects(
  reader: SessionReader,
  query: JsonObject,
  source: JsonObject,
) {
  const sessionId = string(query.sessionId);
  const entry = reader.entry(sessionId, string(query.id));
  const output = entry.links.slice(Number(entry.data.inputCount ?? 0));
  const selected = entry.ref.type === 'call' ? output : [entry.id];
  const ids = new Set(selected.filter((k) => k.startsWith('C')));
  let kind = 'record';
  if (query.view === 'diff') kind = 'diff';
  else {
    const measurements = new Set(
      selected
        .filter((k) => k.startsWith('M'))
        .map((k) => reader.entry(sessionId, k).ref.measurementRef),
    );
    if (measurements.size && Array.isArray(source.evaluations)) {
      const evaluated = new Set(
        source.evaluations
          .map((row) => object(row))
          .filter((row) => measurements.has(row.measurementRef))
          .map((row) => row.candidateRef),
      );
      for (const candidate of reader.sessions.get(sessionId)!.entries.values())
        if (
          candidate.ref.type === 'candidate' &&
          evaluated.has(candidate.ref.candidateRef)
        )
          ids.add(candidate.id);
      if (query.material === undefined) kind = 'evaluation';
    }
    if (!ids.size && entry.ref.type === 'call')
      for (const id of entry.links) if (id.startsWith('C')) ids.add(id);
  }
  return [...ids].map((candidateId) => ({
    candidateId,
    kind,
    ref: string(reader.entry(sessionId, candidateId).ref.candidateRef),
  }));
}

/** One cache per Dreaming run. Only verified, visible candidate receipts can add files. */
export class CandidateSnapshots {
  private readonly snapshots = new Map<string, string>();
  private readonly saved = new Set<string>();
  private readonly limit: number;
  private remaining: number;
  constructor(private readonly history: MemoryHistory) {
    this.limit = Math.min(
      evidenceReadLimit,
      history.config.budget.evidenceBytes ?? Infinity,
      history.context.scope?.limits.evidenceBytes ?? Infinity,
    );
    this.remaining = this.limit;
  }

  async attach(
    reader: SessionReader,
    query: JsonObject,
    material: MemoryMaterial,
  ): Promise<MemoryMaterial> {
    const { source } = material;
    const { config, context } = reader.history;
    if (material.view !== 'training' || !source) return material;
    const links: JsonObject[] = [];
    for (const { candidateId, kind, ref } of subjects(reader, query, source)) {
      context.signal.throwIfAborted();
      const snapshot = config.candidateSnapshots
        ? await this.capture(ref, config.candidateSnapshots)
        : undefined;
      links.push({
        candidateId,
        candidateRef: ref,
        kind,
        ...(snapshot ? { snapshot } : {}),
      });
    }
    if (!links.length) return material;
    const result = {
      ...material,
      source: { ...source, candidateLinks: links },
    };
    // A previously valid citation must still fit when metadata cannot be added.
    return Buffer.byteLength(canonical(result)) <=
      Math.min(config.maxMaterialBytes, this.limit)
      ? result
      : material;
  }

  private save(value: MemoryMaterial, reserved = 0): string | undefined {
    const key = digest(value);
    if (this.saved.has(key)) return key;
    const size = Buffer.byteLength(canonical(value));
    if (
      size > this.history.config.maxMaterialBytes ||
      size + reserved > this.remaining
    )
      return;
    this.history.lib.saveMaterial(value, this.history.config.maxMaterialBytes);
    this.saved.add(key);
    this.remaining -= size;
    return key;
  }

  private async capture(
    ref: string,
    mode: CandidateManifest['mode'],
  ): Promise<string | undefined> {
    const cached = this.snapshots.get(ref);
    if (cached) return cached;
    const { context, config } = this.history;
    const read = candidateReader(context, { remaining: this.limit });
    const current = await read(ref);
    if (
      'omission' in current ||
      (mode === 'changed' && !current.candidate.parentRef)
    )
      return;
    const previous =
      mode === 'changed' && current.candidate.parentRef
        ? await read(current.candidate.parentRef)
        : undefined;
    if (previous && 'omission' in previous) return;
    const manifest: CandidateManifest = { mode, files: [], omitted: 0 };
    // Reserve space for the index before storing a file. A partial snapshot must still be readable.
    const envelope = (value: CandidateManifest) => ({
      name: 'Candidate snapshot',
      view: 'training' as const,
      text: canonical(value),
    });
    let reserved = Buffer.byteLength(
      canonical(envelope({ ...manifest, omitted: current.files.size })),
    );
    for (const [path, file] of current.files) {
      context.signal.throwIfAborted();
      const old = previous?.files.get(path);
      if (old?.base64 === file.base64 && old.mode === file.mode) continue;
      const text =
        eligible(path) &&
        file.base64.length <= 4 * Math.ceil(config.maxMaterialBytes / 3)
          ? textFile(file)
          : null;
      if (text === null || /-----BEGIN [^-]*PRIVATE KEY-----/.test(text)) {
        manifest.omitted++;
        continue;
      }
      const clean = materialText(text);
      const value = {
        name: 'Candidate source',
        view: 'training' as const,
        text: clean,
      };
      const item = {
        path,
        ref: digest(value),
        ...(clean !== text ? { redacted: true } : {}),
      };
      // The index itself is JSON inside a material's text. Count escaped bytes and one delimiter.
      const next =
        reserved + Buffer.byteLength(JSON.stringify(canonical(item))) - 1;
      if (
        next > Math.min(config.maxMaterialBytes, this.remaining) ||
        !this.save(value, next)
      ) {
        manifest.omitted++;
        continue;
      }
      reserved = next;
      manifest.files.push(item);
    }
    const id = this.save(envelope(manifest));
    if (id) this.snapshots.set(ref, id);
    return id;
  }
}
