import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getLogger } from '@logtape/logtape';
import { lock as acquireFileLock } from 'proper-lockfile';
import type { RuntimeContext, JsonObject } from '../../contracts/index.js';
import type { ApplicationBackend } from '../shared/file-application/files.js';
import { safePath } from '../shared/file-application/target.js';
import { digest, object, string } from '../../shared/json.js';
import { InferenceStartupError } from '../../shared/errors.js';
import { reportTaskPhase } from '../../shared/task-progress.js';
import type { RemoteInferenceConfig } from './schema.js';

const namespace = 'application-inference-remote';
const logger = getLogger(['arsi', 'plugin', 'inference']);
interface RemoteBackend extends ApplicationBackend {
  validateInstance(
    instance: JsonObject,
    context: RuntimeContext,
  ): Promise<void>;
}
async function fact(
  services: RuntimeContext,
  key: string,
): Promise<JsonObject | null> {
  try {
    return await services.facts.read(namespace, key);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return null;
    throw error;
  }
}
function positive(value: unknown, fallback: number, field: string): number {
  const result = value ?? fallback;
  if (
    typeof result !== 'number' ||
    !Number.isSafeInteger(result) ||
    result <= 0
  )
    throw new Error(`${field}: expected positive integer`);
  return result;
}
function ratio(value: unknown, field: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= 0 ||
    value > 1
  )
    throw new Error(`${field}: expected number in (0, 1]`);
  return value;
}
function endpointOrigin(raw: unknown): string {
  const value = string(raw, 'endpoint.origin');
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Error('endpoint.origin must be a credential-free HTTP(S) origin');
  return url.origin;
}

type RemoteOwnerState = {
  state: 'absent' | 'valid' | 'invalid';
  owner: JsonObject | null;
};

async function readRemoteOwner(lock: string): Promise<RemoteOwnerState> {
  let raw: string;
  try {
    raw = await readFile(join(lock, 'owner.json'), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return { state: 'absent', owner: null };
    throw error;
  }
  let owner: JsonObject;
  try {
    owner = object(JSON.parse(raw));
  } catch {
    return { state: 'invalid', owner: null };
  }
  try {
    const instanceId = string(owner.instanceId, 'remote owner instanceId');
    const experimentId = string(
      owner.experimentId,
      'remote owner experimentId',
    );
    if (owner.leaseId !== undefined)
      string(owner.leaseId, 'remote owner leaseId');
    const request = object(owner.request, 'remote owner request');
    if (request.instanceId !== instanceId)
      throw new Error('Remote owner request instance mismatch');
    if (request.experimentId !== experimentId)
      throw new Error('Remote owner request experiment mismatch');
    string(request.parametersDigest, 'remote owner parametersDigest');
    return { state: 'valid', owner };
  } catch {
    return { state: 'invalid', owner };
  }
}

async function withFileGuard<T>(
  guard: string,
  operation: () => Promise<T>,
): Promise<T> {
  await mkdir(join(guard, '..'), { recursive: true });
  await writeFile(guard, '', { flag: 'a' });
  const release = await acquireFileLock(guard, {
    realpath: false,
    stale: 30_000,
    retries: {
      retries: 100,
      factor: 1,
      minTimeout: 10,
      maxTimeout: 50,
    },
  });
  try {
    return await operation();
  } finally {
    await release();
  }
}

function requestForInstance(request: JsonObject, instanceId: string): boolean {
  return (
    request.instanceId === instanceId ||
    request.instanceId === `${instanceId}-calibration`
  );
}

function sameLease(
  expected: string | undefined,
  actual: string | undefined,
): boolean {
  return expected === actual;
}

function ownerIdentityConflict(
  owner: JsonObject | null,
  instanceId: string,
  experimentId: string | undefined,
  leaseId: string | undefined,
): boolean {
  if (!owner) return false;
  const identities = [owner];
  if (
    owner.request !== null &&
    typeof owner.request === 'object' &&
    !Array.isArray(owner.request)
  )
    identities.push(owner.request);
  if (
    identities.some(
      (identity) =>
        (typeof identity.instanceId === 'string' &&
          identity.instanceId !== instanceId) ||
        (experimentId !== undefined &&
          typeof identity.experimentId === 'string' &&
          identity.experimentId !== experimentId),
    )
  )
    return true;
  return (
    typeof owner.leaseId === 'string' && !sameLease(leaseId, owner.leaseId)
  );
}

/** A script request is a bounded command, never the lifetime owner of the remote server. */
async function command(
  executable: string,
  script: string,
  request: JsonObject,
  signal: AbortSignal,
): Promise<JsonObject> {
  signal.throwIfAborted();
  return new Promise<JsonObject>((resolveResult, reject) => {
    const child = spawn(executable, [script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const kill = (): void => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], () =>
          child.kill(),
        );
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              'code' in error &&
              error.code === 'ESRCH'
            )
          )
            reject(error);
        }
      }
    };
    signal.addEventListener('abort', kill, { once: true });
    if (signal.aborted) kill();
    let output = '';
    let exceeded = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (output.length + chunk.length > 1024 * 1024) {
        exceeded = true;
        kill();
      } else output += chunk;
    });
    // Script diagnostics may contain deployment credentials; do not relay them.
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.once('error', reject);
    child.once('close', (code) => {
      signal.removeEventListener('abort', kill);
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      if (exceeded) {
        reject(new Error('Remote lifecycle response exceeded 1 MiB'));
        return;
      }
      if (code !== 0) {
        reject(
          new Error(
            `Remote lifecycle ${String(request.action)} command failed (${code}); reconcile remote ownership before retrying`,
          ),
        );
        return;
      }
      try {
        resolveResult(object(JSON.parse(output), 'remote lifecycle response'));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

function assertIdentity(response: JsonObject, request: JsonObject): void {
  if (response.instanceId !== request.instanceId)
    throw new Error('Remote instance ownership mismatch');
  if (
    response.status !== 'stopped' &&
    response.parametersDigest !== request.parametersDigest
  )
    throw new Error('Remote parameter identity mismatch');
}
function checkStartupRejection(response: JsonObject): void {
  if (response.status !== 'startup-failed') return;
  const reason =
    typeof response.reason === 'string' && response.reason.trim()
      ? `: ${response.reason}`
      : '';
  throw new InferenceStartupError(`Remote inference startup failed${reason}`);
}
function verifiedResources(response: JsonObject): JsonObject {
  const resources = object(response.resources, 'remote resources');
  if (
    resources.verified !== true ||
    !Array.isArray(resources.devices) ||
    !resources.devices.length ||
    resources.devices.some((value) => typeof value !== 'string' || !value)
  )
    throw new Error('Remote lifecycle must report verified device identity');
  for (const field of ['host', 'modelIdentity', 'software'])
    string(resources[field], `remote resources.${field}`);
  // Only invariant, queried identity participates in cross-candidate comparisons.
  return {
    verified: true,
    host: resources.host,
    modelIdentity: resources.modelIdentity,
    software: resources.software,
    devices: resources.devices,
  };
}

export async function createRemoteBackend(
  config: RemoteInferenceConfig,
  services: RuntimeContext,
): Promise<RemoteBackend> {
  const { remote, endpoint, healthcheck: health = {} } = config;
  const origin = endpointOrigin(endpoint.origin);
  const basePath = endpoint.basePath ?? '/v1';
  const healthPath = health.path ?? '/health';
  const script = resolve(services.rootDirectory, string(remote.script));
  const executable =
    remote.executable === undefined ? 'python3' : string(remote.executable);
  const scriptDigest = digest(await readFile(script, 'utf8'));
  const parametersFile = safePath(remote.parametersFile ?? 'tuning.json');
  const timeout =
    remote.timeoutMs === undefined
      ? undefined
      : positive(remote.timeoutMs, 0, 'remote.timeoutMs');
  const readinessTimeout =
    health.timeoutMs === undefined
      ? timeout
      : positive(health.timeoutMs, 0, 'healthcheck.timeoutMs');
  const interval = positive(health.intervalMs, 250, 'healthcheck.intervalMs');
  const cleanupTimeout = positive(
    object(config.shutdown ?? {}).gracePeriodMs,
    10000,
    'shutdown.gracePeriodMs',
  );
  const lock = join(
    services.dataDirectory,
    'application-inference',
    'remote-locks',
    digest({ origin }),
  );
  const leaseGuard = join(
    services.dataDirectory,
    'application-inference',
    'remote-lock-guards',
    digest({ origin }),
  );
  const active = new Set<string>();
  const calibration =
    remote.calibration === undefined ? null : object(remote.calibration);
  const discoverParameters = remote.discoverParameters === true;
  const tuneMemory = !calibration;
  let calibrationSweep: { start: number; step: number; steps: number } | null =
    null;
  if (calibration) {
    const start = ratio(calibration.start, 'remote.calibration.start');
    const min = ratio(calibration.min, 'remote.calibration.min');
    const step = ratio(calibration.step, 'remote.calibration.step');
    const steps = Math.floor((start - min + 1e-12) / step);
    if (
      min > start ||
      !Number.isSafeInteger(steps) ||
      (steps > 0 && step < 1e-12)
    )
      throw new Error(
        'remote.calibration: invalid search range or step precision',
      );
    positive(calibration.maxNumSeqs, 1, 'remote.calibration.maxNumSeqs');
    positive(
      calibration.maxNumBatchedTokens,
      1,
      'remote.calibration.maxNumBatchedTokens',
    );
    calibrationSweep = { start, step, steps };
  }
  const invoke = async (
    request: JsonObject,
    signal: AbortSignal,
  ): Promise<JsonObject> => {
    const response = await command(
      executable,
      script,
      request,
      timeout === undefined
        ? signal
        : AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    );
    assertIdentity(response, request);
    return response;
  };
  const waitReady = async (
    request: JsonObject,
    context: RuntimeContext,
  ): Promise<JsonObject> => {
    const signal =
      readinessTimeout === undefined
        ? context.signal
        : AbortSignal.any([
            context.signal,
            AbortSignal.timeout(readinessTimeout),
          ]);
    reportTaskPhase(
      logger,
      context,
      `waiting for remote ${healthPath.split(/[?#]/, 1)[0]}`,
    );
    while (true) {
      signal.throwIfAborted();
      const status = await invoke({ ...request, action: 'status' }, signal);
      if (
        status.status === 'capacity-rejected' ||
        status.status === 'startup-failed'
      )
        return status;
      if (status.status !== 'starting' && status.status !== 'ready')
        throw new Error(
          `Remote service did not become ready: ${String(status.status)}`,
        );
      if (status.status === 'ready') {
        verifiedResources(status);
        try {
          const response = await fetch(origin + healthPath, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          });
          await response.body?.cancel();
          if (response.ok) return status;
        } catch (error) {
          if (signal.aborted) throw error;
        }
      }
      await delay(interval, undefined, { signal });
    }
  };
  const stopRemote = async (
    request: JsonObject,
    signal: AbortSignal,
  ): Promise<void> => {
    const response = await invoke({ ...request, action: 'stop' }, signal);
    if (response.status !== 'stopped')
      throw new Error('Remote service stop outcome is unknown');
  };
  const recoverRemote = async (
    request: JsonObject,
    signal: AbortSignal,
  ): Promise<JsonObject> => {
    const response = await invoke({ ...request, action: 'recover' }, signal);
    if (response.status !== 'stopped')
      throw new Error('Remote service recovery outcome is unknown');
    return response;
  };
  const removeLease = async (
    instanceId: string,
    experimentId: string | undefined,
    leaseId: string | undefined,
    allowInvalid: boolean,
  ): Promise<'removed' | 'absent' | 'foreign'> =>
    withFileGuard(leaseGuard, async () => {
      const state = await readRemoteOwner(lock);
      if (state.state === 'absent') {
        try {
          await stat(lock);
        } catch (error) {
          if (
            error instanceof Error &&
            'code' in error &&
            error.code === 'ENOENT'
          )
            return 'absent';
          throw error;
        }
        if (!allowInvalid) return 'foreign';
        await rm(lock, { recursive: true, force: true });
        return 'removed';
      }
      if (state.state === 'invalid') {
        const owner = state.owner;
        if (ownerIdentityConflict(owner, instanceId, experimentId, leaseId))
          return 'foreign';
        if (!allowInvalid) return 'foreign';
        await rm(lock, { recursive: true, force: true });
        return 'removed';
      }
      const owner = state.owner!;
      if (
        owner.instanceId !== instanceId ||
        (experimentId !== undefined && owner.experimentId !== experimentId) ||
        !sameLease(
          leaseId,
          typeof owner.leaseId === 'string' ? owner.leaseId : undefined,
        )
      )
        return 'foreign';
      await rm(lock, { recursive: true, force: true });
      return 'removed';
    });
  const release = async (
    instance: JsonObject,
    context: Pick<RuntimeContext, 'signal'> &
      Partial<Pick<RuntimeContext, 'experimentId' | 'callId'>>,
  ): Promise<void> => {
    const instanceId = string(instance.instanceId);
    const saved = await fact(services, instanceId);
    const ownerState = await readRemoteOwner(lock);
    const holder = ownerState.owner;
    const savedLeaseId =
      saved && typeof saved.leaseId === 'string' ? saved.leaseId : undefined;
    const holderLeaseId =
      holder && typeof holder.leaseId === 'string' ? holder.leaseId : undefined;
    const stoppedExperimentId =
      saved?.request !== null &&
      saved?.request !== undefined &&
      typeof saved.request === 'object' &&
      !Array.isArray(saved.request) &&
      typeof saved.request.experimentId === 'string'
        ? saved.request.experimentId
        : undefined;
    if (!holder || holder.instanceId !== instanceId) {
      if (saved?.status === 'stopped') {
        await removeLease(instanceId, stoppedExperimentId, savedLeaseId, true);
        active.delete(instanceId);
        return;
      }
      if (saved && saved.status !== 'stopped' && ownerState.state !== 'valid') {
        if (saved.lockDirectory !== lock)
          throw new Error('Remote service lock identity mismatch');
        const recoveryRequest = object(saved.request, 'remote cleanup request');
        if (!requestForInstance(recoveryRequest, instanceId))
          throw new Error('Remote cleanup request identity mismatch');
        const experimentId =
          context.experimentId ??
          instance.experimentId ??
          recoveryRequest.experimentId;
        if (recoveryRequest.experimentId !== experimentId)
          throw new Error('Remote service lock owner mismatch');
        if (
          ownerIdentityConflict(
            holder,
            instanceId,
            experimentId as string,
            savedLeaseId,
          )
        )
          throw new Error('Remote service lock owner mismatch');
        await recoverRemote(
          recoveryRequest,
          AbortSignal.any([
            context.signal,
            AbortSignal.timeout(cleanupTimeout),
          ]),
        );
        await services.facts.write(namespace, instanceId, {
          ...saved,
          request: recoveryRequest,
          status: 'stopped',
          lockDirectory: null,
        });
        const removed = await removeLease(
          instanceId,
          recoveryRequest.experimentId as string,
          savedLeaseId,
          true,
        );
        if (removed === 'foreign')
          throw new Error('Remote service lease changed during recovery');
        active.delete(instanceId);
        return;
      }
      // A losing contender never persisted a private acquisition fact. A
      // well-formed foreign owner is the winner and must remain untouched.
      if (!saved && ownerState.state === 'valid') {
        active.delete(instanceId);
        return;
      }
      if (ownerState.state !== 'absent')
        throw new Error('Remote service lock owner is invalid');
      if (saved && saved.status !== 'stopped')
        throw new Error('Remote service lock owner mismatch');
      active.delete(instanceId);
      return;
    }
    if (saved && saved.status !== 'stopped' && saved.lockDirectory !== lock)
      throw new Error('Remote service lock identity mismatch');
    const request = object(
      saved ? saved.request : holder.request,
      'remote cleanup request',
    );
    const experimentId =
      context.experimentId ?? instance.experimentId ?? request.experimentId;
    if (
      holder.experimentId !== experimentId ||
      request.experimentId !== experimentId
    )
      throw new Error('Remote service lock owner mismatch');
    if (!requestForInstance(request, instanceId))
      throw new Error(
        'Remote ownership intent does not match the cleanup request',
      );
    const leaseId = savedLeaseId ?? holderLeaseId;
    if (
      savedLeaseId !== undefined &&
      holderLeaseId !== undefined &&
      savedLeaseId !== holderLeaseId
    )
      throw new Error('Remote service lease identity mismatch');
    if (saved?.recoveryPending === true) {
      await recoverRemote(
        request,
        AbortSignal.any([context.signal, AbortSignal.timeout(cleanupTimeout)]),
      );
      await services.facts.write(namespace, instanceId, {
        ...saved,
        request,
        status: 'stopped',
        lockDirectory: null,
        ...(leaseId === undefined ? {} : { leaseId }),
        recoveryPending: false,
      });
      const removed = await removeLease(
        instanceId,
        request.experimentId as string,
        leaseId,
        true,
      );
      if (removed === 'foreign')
        throw new Error('Remote service lease changed during recovery');
      active.delete(instanceId);
      return;
    }
    if (!saved || saved.status !== 'stopped') {
      // A published ownership intent precedes the first private fact. Confirm stop
      // using that intent if interruption occurred before the fact was written.
      reportTaskPhase(logger, context, 'stopping remote server');
      await stopRemote(
        request,
        AbortSignal.any([context.signal, AbortSignal.timeout(cleanupTimeout)]),
      );
      await services.facts.write(namespace, instanceId, {
        ...saved,
        request,
        status: 'stopped',
        lockDirectory: null,
        ...(leaseId === undefined ? {} : { leaseId }),
      });
    }
    // A stopped fact can survive an interrupted unlink. Retry the owned unlink;
    // never leave the lease permanently held merely because remote stop succeeded.
    const removed = await removeLease(
      instanceId,
      request.experimentId as string,
      leaseId,
      true,
    );
    if (removed === 'foreign')
      throw new Error('Remote service lease changed during cleanup');
    active.delete(instanceId);
  };
  const verify: ApplicationBackend['verify'] = async (directory, context) => {
    context.signal.throwIfAborted();
    const parameters = object(
      JSON.parse(await readFile(join(directory, parametersFile), 'utf8')),
      'engine parameters',
    );
    if (!Object.keys(parameters).length)
      throw new Error('Engine parameters must not be empty');
    for (const key of Object.keys(parameters)) {
      if (!/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/.test(key))
        throw new Error(
          `Engine parameter ${key} must be a lowercase argument name`,
        );
      if (
        (key === 'gpu_memory_utilization' && !tuneMemory) ||
        [
          'host',
          'port',
          'served_model_name',
          'data_parallel_rpc_port',
        ].includes(key)
      )
        throw new Error(
          `Engine parameter ${key} is owned by deployment or calibration`,
        );
    }
    if (parameters.gpu_memory_utilization !== undefined)
      ratio(parameters.gpu_memory_utilization, 'gpu_memory_utilization');
    return { parameters, parametersDigest: digest(parameters) };
  };
  const comparableResources = (
    resources: JsonObject,
    utilization: number,
  ): JsonObject => ({
    ...resources,
    ...(tuneMemory ? {} : { gpuMemoryUtilization: utilization }),
  });
  return {
    capability: 'inference-endpoint',
    ...(discoverParameters && {
      async describeTarget(context: RuntimeContext): Promise<JsonObject> {
        const signal =
          timeout === undefined
            ? context.signal
            : AbortSignal.any([context.signal, AbortSignal.timeout(timeout)]);
        const response = await command(
          executable,
          script,
          { action: 'describe-parameters' },
          signal,
        );
        const parameterCatalog = object(
          response.parameters,
          'installed engine parameters',
        );
        if (!tuneMemory) delete parameterCatalog.gpu_memory_utilization;
        if (!Object.keys(parameterCatalog).length)
          throw new Error(
            'The inference launcher did not discover any tunable parameters',
          );
        return { parameterCatalog };
      },
    }),
    verify,
    release,
    async validateInstance(instance, context): Promise<void> {
      const instanceId = string(instance.instanceId);
      const saved = await fact(services, instanceId);
      if (!saved || saved.status !== 'running')
        throw new Error('Remote instance requires reconciliation before reuse');
      const request = object(saved.request);
      const ready = await waitReady(request, context);
      if (ready.status !== 'ready')
        throw new Error('Remote instance is no longer ready');
      const expected = object(object(instance.execution).resources);
      const actual = comparableResources(
        verifiedResources(ready),
        ratio(request.memoryUtilization, 'saved memoryUtilization'),
      );
      if (digest(expected) !== digest(actual))
        throw new Error(
          'Remote device/model/software identity changed before reuse',
        );
      active.add(instanceId);
    },
    async acquire(
      _directory,
      identity,
      instanceId,
      context,
    ): Promise<JsonObject> {
      const parameters = object(identity.parameters);
      let utilization = ratio(
        parameters.gpu_memory_utilization ?? remote.memoryUtilization ?? 0.9,
        'memoryUtilization',
      );
      let request: JsonObject = {
        instanceId,
        experimentId: context.experimentId,
        parameters,
        parametersDigest: identity.parametersDigest,
        memoryUtilization: utilization,
        endpoint: { origin, model: string(endpoint.model) },
      };
      const leaseId = randomUUID();
      const persist = async (extra: JsonObject = {}): Promise<void> => {
        await services.facts.write(namespace, instanceId, {
          status: 'starting',
          lockDirectory: lock,
          request,
          leaseId,
          ...extra,
        });
      };
      await mkdir(join(lock, '..'), { recursive: true });
      const pending = await mkdtemp(join(lock, '..', '.pending-'));
      let claimed = false;
      try {
        claimed = await withFileGuard(leaseGuard, async () => {
          let published = false;
          try {
            // Publish a complete owner atomically; a crash while writing the
            // owner leaves only an unpublished temporary directory.
            await writeFile(
              join(pending, 'owner.json'),
              JSON.stringify({
                instanceId,
                experimentId: context.experimentId,
                leaseId,
                request,
              }),
            );
            try {
              await rename(pending, lock);
            } catch (error) {
              if (
                error instanceof Error &&
                'code' in error &&
                ['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(String(error.code))
              ) {
                throw new Error(
                  'Remote inference resources are already leased by another instance',
                  { cause: error },
                );
              }
              throw error;
            }
            published = true;
            await persist();
            return true;
          } catch (error) {
            if (published) await rm(lock, { recursive: true, force: true });
            throw error;
          }
        });
      } finally {
        if (!claimed) await rm(pending, { recursive: true, force: true });
      }
      active.add(instanceId);
      const start = async (): Promise<JsonObject> => {
        let previous = await invoke(
          { ...request, action: 'status' },
          context.signal,
        );
        if (previous.status === 'invalid-owner') {
          await persist({ recoveryPending: true });
          previous = await recoverRemote(
            request,
            AbortSignal.any([
              context.signal,
              AbortSignal.timeout(cleanupTimeout),
            ]),
          );
          await persist({ recoveryPending: false });
        }
        if (previous.status === 'stopped') {
          reportTaskPhase(logger, context, 'starting remote server');
          const started = await invoke(
            { ...request, action: 'start' },
            context.signal,
          );
          if (
            started.status === 'capacity-rejected' ||
            started.status === 'startup-failed'
          )
            return started;
          if (!['ready', 'starting'].includes(String(started.status)))
            throw new Error(`Remote start failed: ${String(started.status)}`);
        } else if (!['ready', 'starting'].includes(String(previous.status)))
          throw new Error(
            `Remote state requires reconciliation: ${String(previous.status)}`,
          );
        return waitReady(request, context);
      };
      const calibrationKey = `calibration-${digest({ experimentId: context.experimentId, origin, scriptDigest, calibration })}`;
      const previousCalibration = calibration
        ? await fact(services, calibrationKey)
        : null;
      if (calibration && calibrationSweep && !previousCalibration) {
        let selected: JsonObject | null = null;
        const { start: initial, step, steps } = calibrationSweep;
        for (let index = 0; index <= steps; index++) {
          context.signal.throwIfAborted();
          const value = Number((initial - step * index).toFixed(12));
          const probeParameters = {
            ...parameters,
            max_num_seqs: calibration.maxNumSeqs,
            max_num_batched_tokens: calibration.maxNumBatchedTokens,
          };
          request = {
            ...request,
            instanceId: `${instanceId}-calibration`,
            parameters: probeParameters,
            parametersDigest: digest(probeParameters),
            memoryUtilization: value,
          };
          await persist();
          const result = await start();
          checkStartupRejection(result);
          await stopRemote(request, AbortSignal.timeout(cleanupTimeout));
          if (result.status === 'ready') {
            selected = {
              memoryUtilization: value,
              resources: verifiedResources(result),
            };
            break;
          }
        }
        if (!selected)
          throw new InferenceStartupError(
            'No memory utilization passed remote calibration',
          );
        await services.facts.write(namespace, calibrationKey, selected);
      }
      const calibrated = calibration
        ? await fact(services, calibrationKey)
        : null;
      if (calibrated)
        utilization = ratio(
          calibrated.memoryUtilization,
          'saved calibration.memoryUtilization',
        );
      request = {
        ...request,
        instanceId,
        parameters,
        parametersDigest: identity.parametersDigest,
        memoryUtilization: utilization,
      };
      await persist();
      const ready = await start();
      checkStartupRejection(ready);
      if (ready.status !== 'ready')
        throw new InferenceStartupError(
          'Remote candidate exceeded calibrated memory capacity',
        );
      const resources = verifiedResources(ready);
      if (calibrated && digest(resources) !== digest(calibrated.resources))
        throw new Error(
          'Remote device/model/software identity differs from calibration',
        );
      await services.facts.write(namespace, instanceId, {
        status: 'running',
        lockDirectory: lock,
        request,
        leaseId,
      });
      return {
        kind: 'inference-endpoint',
        instanceId,
        baseUrl: origin + basePath,
        model: string(endpoint.model),
        resources: comparableResources(resources, utilization),
        ...(tuneMemory ? { gpuMemoryUtilization: utilization } : {}),
        parametersDigest: identity.parametersDigest,
        credentialRef: object(config.credentials ?? {}).apiKeyEnv ?? null,
      };
    },
    async dispose(): Promise<void> {
      for (const instanceId of [...active])
        await release(
          { instanceId },
          { signal: AbortSignal.timeout(cleanupTimeout) },
        );
    },
  };
}
