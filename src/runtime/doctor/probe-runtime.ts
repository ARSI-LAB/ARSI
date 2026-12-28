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

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeContext } from '../../contracts/index.js';
import type { Runtime } from '../context.js';
import { FileWorkspaces } from '../storage/index.js';
import { Manager } from '../manager/index.js';
import { agentProcessLauncher } from '../services/agent-execution/process.js';

interface CleanupFailure {
  id: string;
  error: unknown;
}

interface ProbeRuntime {
  createBindingContext(
    bindingIndex: number,
    bindingId: string,
  ): Promise<RuntimeContext>;
  dispose(): Promise<CleanupFailure[]>;
}

async function readArtifactWithFallback<T>(
  readFromProbe: () => Promise<T>,
  readFromSource: () => Promise<T>,
): Promise<T> {
  try {
    return await readFromProbe();
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
    return readFromSource();
  }
}

async function rejectExperimentOperation(): Promise<never> {
  throw new Error('Doctor does not execute Agents, Policies, or Measurements');
}

function createProbeContext(
  source: RuntimeContext['artifacts'] | undefined,
  probeManager: Manager,
  signal: AbortSignal,
): RuntimeContext {
  const experimentId = 'doctor-' + randomUUID();
  const probeArtifacts = probeManager.artifactsFor(experimentId);
  // Reads may use the explicitly selected experiment. Writes always stay in the probe.
  const artifacts: RuntimeContext['artifacts'] = source
    ? {
        putJson: probeArtifacts.putJson.bind(probeArtifacts),
        capture: probeArtifacts.capture.bind(probeArtifacts),
        readJson: (ref, maxBytes) =>
          readArtifactWithFallback(
            () => probeArtifacts.readJson(ref, maxBytes),
            () => source.readJson(ref, maxBytes),
          ),
        materialize: (ref, directory) =>
          readArtifactWithFallback(
            () => probeArtifacts.materialize(ref, directory),
            () => source.materialize(ref, directory),
          ),
      }
    : probeArtifacts;
  return probeManager.context.extend({
    signal,
    cleanup: new AbortController().signal,
    experimentId,
    facts: probeManager.records(experimentId),
    callId: 'doctor',
    runAgentProcess(this: RuntimeContext, spec, onLine) {
      return agentProcessLauncher({
        project: this.agentProject ?? this.directory,
        signal: this.signal,
      })(spec, onLine);
    },
    artifacts,
    workspaces: new FileWorkspaces(
      join(probeManager.directory, 'workspaces'),
      artifacts,
    ),
    invoke: rejectExperimentOperation,
    invokeAgent: rejectExperimentOperation,
    application: rejectExperimentOperation,
    recordCandidate: rejectExperimentOperation,
    readCandidate: rejectExperimentOperation,
    recordMeasurement: rejectExperimentOperation,
    readMeasurement: rejectExperimentOperation,
    withInstance: rejectExperimentOperation,
    charge: rejectExperimentOperation,
  });
}

async function disposeProbeRuntime(
  temporaryDirectory: string,
  probeManager: Manager | undefined,
): Promise<CleanupFailure[]> {
  const failures: CleanupFailure[] = [];
  try {
    await probeManager?.dispose();
  } catch (error) {
    failures.push({ id: 'doctor.cleanup.0', error });
  }
  try {
    await rm(temporaryDirectory, { recursive: true, force: true });
  } catch (error) {
    failures.push({ id: 'doctor.cleanup.storage', error });
  }
  return failures;
}

export async function openProbeRuntime(
  sourceRuntime: Runtime,
  signal: AbortSignal,
  experimentId?: string,
): Promise<ProbeRuntime> {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'arsi-doctor-'));
  let probeManager: Manager | undefined;
  const dispose = (): Promise<CleanupFailure[]> =>
    disposeProbeRuntime(temporaryDirectory, probeManager);

  try {
    const manager = new Manager({
      registry: sourceRuntime.registry,
      rootDirectory: sourceRuntime.context.rootDirectory,
      directory: temporaryDirectory,
    });
    probeManager = manager;
    const probeContext = createProbeContext(
      experimentId === undefined
        ? undefined
        : sourceRuntime.manager.artifactsFor(experimentId),
      manager,
      signal,
    );
    return {
      async createBindingContext(
        bindingIndex,
        bindingId,
      ): Promise<RuntimeContext> {
        const bindingDirectory = join(
          temporaryDirectory,
          `probe-${bindingIndex}`,
        );
        await mkdir(bindingDirectory);
        return probeContext.extend({ directory: bindingDirectory, bindingId });
      },
      dispose,
    };
  } catch (error) {
    const failures = await dispose();
    if (failures.length)
      throw new AggregateError(
        [error, ...failures.map((failure) => failure.error)],
        'Failed to prepare the doctor probe Runtime',
      );
    throw error;
  }
}
