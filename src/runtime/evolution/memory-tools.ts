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

import { MemoryMeter, type MemoryBudget } from './memory-meter.js';
import type {
  AgentObservation,
  AgentTool,
  JsonObject,
  JsonValue,
  MemoryMaterial,
  RuntimeContext,
} from '../../contracts/index.js';
import { digest, object, string, strings } from '../../shared/json.js';
import type { RuntimeTools } from '../services/agent-execution/runtime-tools.js';
import type { PublishToolFile } from '../services/agent-execution/tool-files.js';
import { attemptKey } from '../storage/history.js';
import {
  callReference,
  SessionStore,
  type SessionNote,
} from '../storage/session-memory.js';
import { memoryGuidance, memoryTools } from './memory-tool-definitions.js';
import { memoryProjection } from './memory-visibility.js';
import { excerpt, type SessionReader } from './session-reader.js';
import type { CandidateSnapshots } from './candidate-snapshots.js';
import type { GlobalReader } from './global-reader.js';

export type Writer = {
  source: SessionNote['source'];
  owner: string;
  call?: JsonObject;
};
export class MemoryTools implements RuntimeTools {
  readonly tools: AgentTool[];
  readonly initialGuidance = memoryGuidance;
  readonly replayKey: string;
  readonly queries: JsonObject[] = [];
  private readonly meter?: MemoryMeter;
  bindAttempt(receipt: JsonObject): void {
    if (this.writer?.source !== 'AgentMemory' || this.writer.call) return;
    this.writer.call = callReference(receipt);
    this.writer.owner = attemptKey(receipt);
  }
  beforeLaunch(): void {
    this.meter?.beforeLaunch();
  }
  usage(observation: AgentObservation, round: number): void {
    this.meter?.observe(observation, round);
  }
  async settleUsage(context: RuntimeContext): Promise<void> {
    await this.meter?.settle(context);
  }
  private readonly proofs = new Map<string, JsonObject>();
  constructor(
    readonly reader: SessionReader,
    readonly global: GlobalReader,
    readonly project: 'task' | 'independent',
    key: string,
    private readonly writer?: Writer,
    budget?: MemoryBudget,
  ) {
    if (budget) this.meter = new MemoryMeter(budget);
    this.tools = memoryTools(!!writer);
    this.replayKey = digest({
      key,
      view: reader.history.config.evidenceView,
      version: global.version,
      source: reader.sourceSnapshot,
      session: reader.current,
    });
  }
  handles(name: string): boolean {
    return this.tools.some((tool) => tool.name === name);
  }
  checkpoint(): JsonObject {
    return {
      memoryToolKey: this.replayKey,
      memoryQueries: structuredClone(this.queries),
      memoryProofs: Object.fromEntries(this.proofs),
    };
  }
  receiptMetadata(): JsonObject {
    return this.checkpoint();
  }
  restoreReceipt(metadata: JsonObject): void {
    if (
      metadata.memoryToolKey !== this.replayKey ||
      !Array.isArray(metadata.memoryQueries)
    )
      throw new Error('Mismatched Memory tool receipt');
    this.queries.splice(
      0,
      this.queries.length,
      ...metadata.memoryQueries.map((item) => object(item)),
    );
    this.proofs.clear();
    for (const [key, value] of Object.entries(object(metadata.memoryProofs)))
      this.proofs.set(key, object(value));
  }
  /** Proofs are created only by reading an authorized object. Re-resolve them before publication. */
  async evidence(
    id: string,
    snapshots?: CandidateSnapshots,
  ): Promise<MemoryMaterial> {
    const query = this.proofs.get(id);
    if (!query)
      throw new Error(
        'Read the supporting Session record before citing it: ' + id,
      );
    const material = await this.reader.detail(query);
    if (id !== this.proofId(material))
      throw new Error('The cited material changed');
    return snapshots
      ? snapshots.attach(this.reader, query, material)
      : material;
  }
  private proofId(material: MemoryMaterial): string {
    return 'proof-' + digest(material).slice(0, 24);
  }

  private async append(
    input: JsonObject,
    ctx: RuntimeContext,
  ): Promise<JsonObject> {
    const { writer, reader } = this;
    if (!writer) throw new Error('Session notes are not authorized');
    const refs = strings(input.refs ?? []).map(
      (key) => reader.entry(reader.current, key).ref,
    );
    if (writer.call) refs.unshift(writer.call);
    const text = string(memoryProjection(string(input.text), 'training'));
    if (!text.trim()) throw new Error('Empty Session note');
    const noteId = 'note-' + digest({ writer, text, refs }).slice(0, 24);
    await new SessionStore(ctx.dataDirectory, ctx.experimentId).note(
      reader.current,
      {
        noteId,
        text,
        refs,
        source: writer.source,
        policySources: [...reader.selection.values()].map((source) =>
          string(source.summary.path),
        ),
        ...(writer.source === 'AgentMemory' ? { owner: writer.owner } : {}),
      },
    );
    return { sessionId: reader.current, noteId };
  }
  async execute(
    name: string,
    input: JsonObject,
    validate: (raw: unknown) => void,
    signal: AbortSignal,
    publish: PublishToolFile,
  ): Promise<JsonValue> {
    if (!this.handles(name)) throw new Error('Unauthorized Memory tool');
    signal.throwIfAborted();
    validate(input);
    const { reader, global } = this;
    const { context, config } = reader.history;
    const query: JsonObject = {
      name,
      status: 'failed',
      ...(name === 'write_session_note'
        ? {}
        : { input: memoryProjection(input, 'training') }),
    };
    this.queries.push(query);
    let result: JsonObject;
    switch (name) {
      case 'session_index':
        result = reader.index(input);
        break;
      case 'global_index':
        result = global.index(input);
        break;
      case 'global_query':
        result = await global.query(input, publish);
        break;
      case 'write_session_note':
        result = await this.append(input, context);
        break;
      case 'session_query': {
        if (input.id === undefined) {
          if (input.material || input.view || input.file)
            throw new Error('Specify sessionId and id');
          result = reader.search(input);
          break;
        }
        const material = await reader.detail(input);
        signal.throwIfAborted();
        const proof = this.proofId(material);
        const limit = Math.min(
          config.maxMaterialBytes,
          config.budget.evidenceBytes ?? Infinity,
          context.scope?.limits.evidenceBytes ?? Infinity,
        );
        const canCite = Buffer.byteLength(JSON.stringify(material)) <= limit;
        if (input.file && !canCite)
          throw new Error(
            'Material exceeds the evidence budget. Read a page instead.',
          );
        const content = input.file
          ? { path: await publish(digest(material), material.text) }
          : excerpt(material.text, input);
        const expose =
          this.project === 'independent' &&
          canCite &&
          input.view !== 'materials';
        if (expose) this.proofs.set(proof, structuredClone(input));
        result = {
          sessionId: string(input.sessionId),
          id: string(input.id),
          ...content,
          ...(expose ? { evidence: proof } : {}),
        };
        break;
      }
      default:
        throw new Error('Unknown Memory tool');
    }
    signal.throwIfAborted();
    query.bytes = Buffer.byteLength(JSON.stringify(result));
    query.status = 'succeeded';
    return result;
  }
}
