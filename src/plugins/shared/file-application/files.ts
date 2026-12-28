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

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseDocument } from 'yaml';
import type {
  ApplicationInput,
  ApplicationOutput,
  RuntimeContext,
  JsonObject,
  Operation,
  Workspace,
} from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import {
  checkBaselineChanges,
  checkTarget,
  parseTarget,
  scanTree,
  type FileTree,
  type ChangedFile,
  type Target,
} from './target.js';
import { errorText, InferenceStartupError } from '../../../shared/errors.js';

const ref = { type: 'string', minLength: 1 };
export type FileApplicationConfig = {
  target: { schema: string | JsonObject };
  baseline: { directory: string } | { artifactRef: string };
};
export const fileConfigProperties: JsonObject = {
  target: {
    type: 'object',
    properties: {
      schema: { type: ['string', 'object'], 'x-rsi-path': 'local-file' },
    },
    required: ['schema'],
    additionalProperties: false,
  },
  baseline: {
    type: 'object',
    properties: {
      directory: { ...ref, 'x-rsi-path': 'local-directory' },
      artifactRef: ref,
    },
    oneOf: [
      { required: ['directory'], not: { required: ['artifactRef'] } },
      { required: ['artifactRef'], not: { required: ['directory'] } },
    ],
    additionalProperties: false,
  },
};
export interface ApplicationBackend {
  capability: string;
  checkBaseline?: boolean;
  /** Check a user-supplied directory before copying its bytes into the artifact store. */
  beforeCapture?(directory: string, context: RuntimeContext): Promise<void>;
  validateChanges?(changes: ChangedFile[], after: FileTree): void;
  /** Recheck and take ownership of a ready instance when the backend supports adoption. */
  resume?(instance: JsonObject, context: RuntimeContext): Promise<void>;
  describeTarget?(context: RuntimeContext): Promise<JsonObject>;
  verify(directory: string, context: RuntimeContext): Promise<JsonObject>;
  acquire(
    directory: string,
    identity: JsonObject,
    instanceId: string,
    context: RuntimeContext,
    artifactRef?: string,
  ): Promise<JsonObject>;
  release(instance: JsonObject, context: RuntimeContext): Promise<void>;
  dispose(): Promise<void>;
}
export async function readInstance(
  services: RuntimeContext,
  id: string,
): Promise<JsonObject | null> {
  try {
    return await services.facts.read('instances', id);
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return null;
    throw error;
  }
}
export async function readTarget(
  config: FileApplicationConfig,
  root: string,
): Promise<{ raw: JsonObject; target: Target }> {
  const setting = config.target.schema;
  let raw: JsonObject;
  if (typeof setting === 'string') {
    const doc = parseDocument(await readFile(resolve(root, setting), 'utf8'), {
      uniqueKeys: true,
    });
    if (doc.errors.length)
      throw new Error(doc.errors.map((e) => e.message).join('; '));
    raw = object(doc.toJS({ maxAliasCount: 0 }), 'target');
  } else raw = object(setting, 'target.schema');
  return { raw, target: parseTarget(raw) };
}
interface FileApplicationState {
  services: RuntimeContext;
  baseline: FileApplicationConfig['baseline'];
  target: Target;
  raw: JsonObject;
  backend: ApplicationBackend;
  active: Map<string, RuntimeContext>;
}
export type FileApplication = Operation<ApplicationInput, ApplicationOutput> & {
  readonly target: Target;
};

async function releaseInstance(
  state: FileApplicationState,
  instanceId: string,
  context: RuntimeContext,
): Promise<Extract<ApplicationOutput, { action: 'release' }>> {
  const { services, backend, active } = state;
  const instance = await readInstance(services, instanceId);
  if (!instance || instance.experimentId !== context.experimentId)
    throw new Error(`unknown application instance: ${instanceId}`);
  if (instance.status === 'released') {
    active.delete(instanceId);
    return { action: 'release', instanceId, status: 'released' };
  }
  await backend.release(instance, context);
  if (typeof instance.workspaceRef === 'string')
    await services.workspaces.release(instance.workspaceRef);
  await services.facts.write('instances', instanceId, {
    ...instance,
    status: 'released',
  });
  active.delete(instanceId);
  return { action: 'release', instanceId, status: 'released' };
}

async function validateSnapshot(
  input: Extract<ApplicationInput, { action: 'validate' | 'commit' }>,
  parentArtifactRef: string,
  artifactRef: string,
  context: RuntimeContext,
  { services, target, backend }: FileApplicationState,
): Promise<ChangedFile[]> {
  const parentSpace = await services.workspaces.create(parentArtifactRef);
  let snapshot: Workspace | undefined;
  try {
    snapshot = await services.workspaces.create(artifactRef);
    const [before, after] = await Promise.all([
      scanTree(parentSpace.directory),
      scanTree(snapshot.directory),
    ]);
    const changes = checkTarget(before, after, target, input.editConstraints);
    backend.validateChanges?.(changes, after);
    if (backend.checkBaseline && changes.length) {
      const { initialCandidateRef } = await context.applicationMetadata();
      const initial = await context.readCandidate(string(initialCandidateRef));
      if (initial.artifactRef !== parentArtifactRef) {
        const original = await services.workspaces.create(initial.artifactRef);
        try {
          const overall = checkBaselineChanges(
            await scanTree(original.directory),
            after,
            target,
          );
          backend.validateChanges?.(overall, after);
        } finally {
          await services.workspaces.release(original.ref);
        }
      }
    }
    if (changes.length) await backend.verify(snapshot.directory, context);
    context.signal.throwIfAborted();
    return changes;
  } finally {
    const released = await Promise.allSettled([
      services.workspaces.release(parentSpace.ref),
      ...(snapshot ? [services.workspaces.release(snapshot.ref)] : []),
    ]);
    if (input.action === 'validate') {
      const failure = released.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
    }
  }
}

async function executeFileApplication(
  input: ApplicationInput,
  context: RuntimeContext,
  state: FileApplicationState,
): Promise<ApplicationOutput> {
  context.signal?.throwIfAborted();
  const { action } = input;
  switch (action) {
    case 'initialize': {
      const { services, backend, baseline, raw, target } = state;
      let artifactRef: string;
      if ('artifactRef' in baseline) artifactRef = baseline.artifactRef;
      else {
        const directory = resolve(
          services.rootDirectory,
          string(baseline.directory, 'baseline.directory'),
        );
        await backend.beforeCapture?.(directory, context);
        artifactRef = await services.artifacts.capture(directory);
      }
      const workspace = await services.workspaces.create(artifactRef);
      try {
        const tree = await scanTree(workspace.directory);
        for (const entry of target.entries)
          if (
            entry.kind === 'file' &&
            !entry.changes.includes('create') &&
            !tree[entry.path]
          )
            throw new Error(
              `Target file is missing from baseline: ${entry.path}`,
            );
        await backend.verify(workspace.directory, context);
        const details = await backend.describeTarget?.(context);
        const initialCandidateRef = await context.recordCandidate(
          artifactRef,
          null,
        );
        return {
          action: 'initialize',
          initialCandidateRef,
          target: details ? { ...raw, ...details } : raw,
          capabilities: [backend.capability],
        };
      } finally {
        await services.workspaces.release(workspace.ref);
      }
    }
    case 'validate': {
      const parent = await context.readCandidate(input.parentCandidateRef);
      await validateSnapshot(
        input,
        parent.artifactRef,
        input.artifactRef,
        context,
        state,
      );
      return { action: 'validate' };
    }
    case 'commit': {
      const { services } = state;
      const { parentCandidateRef, editRef } = input;
      const parent = await context.readCandidate(parentCandidateRef);
      const edit = await services.workspaces.read(editRef);
      if (edit.parentCandidateRef !== parentCandidateRef)
        throw new Error('editRef parent candidate identity mismatch');
      const artifactRef = await services.artifacts.capture(edit.directory);
      const changes = await validateSnapshot(
        input,
        parent.artifactRef,
        artifactRef,
        context,
        state,
      );
      context.signal.throwIfAborted();
      if (!changes.length)
        return {
          action: 'commit',
          status: 'no-change',
          candidateRef: parentCandidateRef,
          diffRef: null,
        };
      const candidateRef = await context.recordCandidate(
        artifactRef,
        parentCandidateRef,
      );
      const diffRef = await services.artifacts.putJson({
        parentCandidateRef,
        candidateRef,
        changes,
      });
      return { action: 'commit', status: 'created', candidateRef, diffRef };
    }
    case 'acquire': {
      const { services, backend, active } = state;
      const instanceId = string(input.instanceId);
      if (input.capability !== backend.capability)
        throw new Error(
          `Application does not support ${String(input.capability)}`,
        );
      const candidateRef = string(input.candidateRef);
      const candidate = await context.readCandidate(candidateRef);
      const existing = await readInstance(services, instanceId);
      if (existing) {
        if (
          existing.experimentId !== context.experimentId ||
          existing.candidateRef !== candidateRef
        )
          throw new Error('instance identity conflict');
        if (existing.status === 'ready') {
          if (backend.resume) {
            await backend.resume(existing, context);
            active.set(instanceId, context);
          }
          await services.workspaces.read(string(existing.workspaceRef));
          return {
            action: 'acquire',
            instanceId,
            execution: object(existing.execution),
          };
        }
        throw new Error(
          `instance requires reconciliation: ${String(existing.status)}`,
        );
      }
      const intent: JsonObject = {
        instanceId,
        candidateRef,
        experimentId: context.experimentId,
        callId: context.callId,
        status: 'preparing',
        workspaceRef: null,
      };
      await services.facts.write('instances', instanceId, intent);
      active.set(instanceId, context);
      const workspace = await services.workspaces.create(candidate.artifactRef);
      let instance: JsonObject = {
        ...intent,
        workspaceRef: workspace.ref,
        directory: workspace.directory,
      };
      await services.facts.write('instances', instanceId, instance);
      try {
        const identity = await backend.verify(workspace.directory, context);
        const execution = {
          ...(await backend.acquire(
            workspace.directory,
            identity,
            instanceId,
            context,
            candidate.artifactRef,
          )),
          workspaceRef: workspace.ref,
          directory: workspace.directory,
          artifactDigest: candidate.artifactRef,
        };
        instance = {
          ...((await readInstance(services, instanceId)) ?? instance),
          status: 'ready',
          execution,
        };
        await services.facts.write('instances', instanceId, instance);
        return { action: 'acquire', instanceId, execution };
      } catch (error) {
        try {
          await releaseInstance(
            state,
            instanceId,
            context.extend({ signal: context.cleanup }),
          );
        } catch (cleanupError) {
          await services.facts.write('instances', instanceId, {
            ...instance,
            status: 'unknown',
            cleanupError: errorText(cleanupError),
          });
          if (error instanceof InferenceStartupError)
            throw Object.assign(
              new AggregateError(
                [error, cleanupError],
                'Inference startup failed and cleanup could not confirm release',
              ),
              { status: 'unknown' },
            );
        }
        throw error;
      }
    }
    case 'release':
      return releaseInstance(state, input.instanceId, context);
    default:
      throw new Error(`Unsupported application action ${String(action)}`);
  }
}

async function disposeFileApplication(
  state: FileApplicationState,
): Promise<void> {
  const { active, backend } = state;
  const results = await Promise.allSettled(
    [...active].map(([instanceId, context]) =>
      releaseInstance(
        state,
        instanceId,
        context.extend({ signal: context.cleanup }),
      ),
    ),
  );
  await backend.dispose();
  const failed = results.find((result) => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

export async function createFileApplication(
  config: FileApplicationConfig,
  services: RuntimeContext,
  backend: ApplicationBackend,
): Promise<FileApplication> {
  const { raw, target } = await readTarget(config, services.rootDirectory);
  const state: FileApplicationState = {
    services,
    baseline: config.baseline,
    target,
    raw,
    backend,
    active: new Map(),
  };
  return {
    target,
    execute: (input, context) => executeFileApplication(input, context, state),
    dispose: () => disposeFileApplication(state),
  };
}
