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

import type { FileTreeArtifact } from '../models/file-tree.js';
import type { Candidate } from '../models/candidate.js';
import type { JsonObject, JsonValue } from '../json.js';
import type { EventPipeline } from './events.js';
import type {
  AgentDeliveryOptions,
  AgentInput,
  AgentOutput,
} from '../plugin-types/agent.js';
import type { RuntimeEvolutionEvidenceView } from '../runtime-evolution.js';
import type {} from './context.js';

export interface ArtifactStore {
  putJson(value: unknown): Promise<string>;
  readJson(ref: string, maxBytes?: number): Promise<JsonValue>;
  capture(directory: string): Promise<string>;
  /** Capture the same immutable tree and a separately verifiable index for member reads. */
  captureIndexed?(
    directory: string,
  ): Promise<{ treeRef: string; indexRef: string }>;
  materialize(ref: string, directory: string): Promise<void>;
}
export interface FactStore {
  /** List experiment IDs without opening other records during workspace cleanup. */
  experimentIds?(): Promise<string[]>;
  read(kind: string, id: string): Promise<JsonObject>;
  write(kind: string, id: string, value: JsonObject): Promise<void>;
  list(kind: string): Promise<JsonObject[]>;
  /** Iterates facts without retaining all record bodies in memory. */
  scan?(kind: string): AsyncIterable<JsonObject>;
}
export interface Workspace {
  ref: string;
  directory: string;
  parentCandidateRef: string | null;
}
export interface WorkspaceService {
  /** A supplied ref reopens a matching workspace across concurrent creates and retries. */
  create(
    artifactRef?: string,
    parentCandidateRef?: string,
    ref?: string,
  ): Promise<Workspace>;
  read(ref: string): Promise<Workspace>;
  release(ref: string): Promise<void>;
}
export interface HarnessEvidenceRequest {
  view: RuntimeEvolutionEvidenceView;
  mode: 'compact' | 'query';
  focus: 'quality' | 'resources' | 'tools' | 'latency' | 'usage';
  agentRef: string;
  textOnly: boolean;
}
declare module './context.js' {
  interface RuntimeContext<C extends JsonObject = JsonObject> {
    readonly event: EventPipeline<C>;
    rootDirectory: string;
    /** Stable local runtime data root; plugins own their subdirectories and cleanup. */
    dataDirectory: string;
    /** Prepared input project shared with native delegates. */
    agentProject?: string;
    /** Stable, call-owned location for backend session data across confirmed rounds. */
    readonly agentSessionDirectory?: string;
    runAgentProcess(
      this: RuntimeContext,
      spec: import('./agent-execution.js').AgentProcessSpec,
      onLine: import('./agent-execution.js').AgentLineHandler,
    ): Promise<void>;
    artifacts: ArtifactStore;
    facts: FactStore;
    workspaces: WorkspaceService;
    /** Report configuration pointers actually used during this attempt. Only granted paths are retained. */
    reportRevisionUse?(...pointers: string[]): void;
    readCandidate(this: RuntimeContext, ref: string): Promise<Candidate>;
    recordCandidate(
      this: RuntimeContext,
      artifactRef: string,
      parentRef: string | null,
    ): Promise<string>;
    recordMeasurement(
      this: RuntimeContext,
      measurement: JsonObject,
    ): Promise<string>;
    /** Sealed text resources by package-relative name, available only to dynamic plugins. */
    readonly pluginResources?: Readonly<Record<string, string>>;
    /** Effective service names on a scoped host call. This hint never grants access. */
    readonly grantedServices?: readonly import('../plugin-evolution.js').PluginService[];
    readMeasurement(this: RuntimeContext, ref: string): Promise<JsonObject>;
    application(this: RuntimeContext, input: JsonObject): Promise<JsonObject>;
    applicationMetadata(this: RuntimeContext): Promise<JsonObject>;
    /** During an evolution call, preflight a proposed resource tree before publishing it. */
    readonly validateResourceEdit?: {
      (artifactRef: string): Promise<void>;
      /** Preview the exact current draft without writing an artifact or committing a revision. */
      preview?(
        name: string,
        tree: FileTreeArtifact,
        signal: AbortSignal,
      ): Promise<JsonObject>;
      development?: AgentDeliveryOptions['development'];
      /** Literal directories selected by Reflection for these exact edit constraints. */
      directoryRootsFor?(constraints: JsonObject): readonly string[];
    };
    /** Available only in the Memory operation selected by an evolution trigger. */
    readonly memory?: import('../plugin-types/memory.js').MemoryRuntime;
    /** Business validation scoped to an admitted Agent invocation. */
    readonly agentDelivery?: AgentDeliveryOptions;
    /** Available to the executing backend. Rejects invalid tool submissions immediately. */
    callAgentTool(name: string, input: JsonObject): Promise<JsonValue>;
    invokeAgent(
      this: RuntimeContext,
      agentRef: string,
      input: AgentInput,
      options?: AgentDeliveryOptions,
    ): Promise<AgentOutput>;
    /** Trusted built-in proposals only. The host resolves the admitted call's own inputs. */
    prepareHarnessEvidence?(
      this: RuntimeContext,
      request: HarnessEvidenceRequest,
    ): Promise<{ summary: JsonObject; context: RuntimeContext } | undefined>;
    readEvidence(
      this: RuntimeContext,
      refs: string[],
      options?: {
        format?: 'files';
        view?: RuntimeEvolutionEvidenceView | 'delivery';
        /** Requested serialized-output budget. JSON projections and scoped reads may apply a lower limit. */
        maxBytes?: number;
      },
    ): Promise<JsonValue>;
    invoke(
      this: RuntimeContext,
      binding: string,
      input: JsonValue,
    ): Promise<JsonValue>;
    /** Records usage. The metric name `scopes` is reserved for per-scope counters. */
    charge(this: RuntimeContext, metric: string, amount: number): Promise<void>;
    withInstance<T>(
      this: RuntimeContext,
      candidateRef: string,
      capability: string,
      use: (execution: JsonObject) => Promise<T>,
    ): Promise<T>;
  }
}
