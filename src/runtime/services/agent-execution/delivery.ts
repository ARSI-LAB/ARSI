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

import { activeTools } from './runtime-tools.js';
import { getLogger } from '@logtape/logtape';
import {
  parseEditSnapshotItems,
  type EditSnapshotItem,
} from '../../../contracts/models/agent-edit-snapshot.js';
import { basename, dirname, join } from 'node:path';
import type {
  JsonObject,
  Operation,
  RuntimeContext,
} from '../../../contracts/index.js';
import type {
  AgentInput,
  AgentToolCall,
} from '../../../contracts/plugin-types/agent.js';
import {
  AgentDeliveryIncompleteError,
  AgentSessionUnavailableError,
  OperationRejectedError,
} from '../../../contracts/runtime/errors.js';
import { digest, object, string, strings } from '../../../shared/json.js';
import {
  compileSchema,
  validateSchemaDefinition,
} from '../../../shared/schema.js';
import {
  agentSupplementLimit,
  deliverySupplement,
  terminalAgentTool,
} from '../../../shared/agent-delivery.js';
import { isUnknownOutcome } from '../../../shared/errors.js';
import { optionalFact } from '../../../shared/optional-fact.js';
import {
  ArtifactAdmissionError,
  removePrivateTree,
} from '../../storage/index.js';
import { persistFact } from '../../storage/persistence-error.js';
import { executeAgentRound } from './execute-round.js';
import {
  agentDeliveryKey,
  guidanceForReplay,
  replayInput,
  sealedAgentReplay,
} from './delivery-key.js';
import {
  captureAgentDirectory,
  captureEditItems,
  prepareAgentDeliveryDirectory,
  prepareEditAttempt,
  removeSealedSession,
  reopenEditDirectory,
  verifyEditSnapshot,
  restoreAcceptedEdits,
} from './edit-snapshot.js';

const logger = getLogger(['arsi', 'runtime', 'cleanup']);

export type AdmittedAgentInput = Omit<AgentInput, 'sessionId'>;

type Checkpoint = {
  workspaceRef: string;
  directories: string[];
  accepted: AgentToolCall[];
  missing: string;
  files?: EditSnapshotItem[];
  session?: { id: string; workspace: string };
};

type ReturnedRound = {
  traceAttemptId: string;
  text: string;
  workspace: string;
  accepted: AgentToolCall[];
  sessionId?: string;
  captured?: EditSnapshotItem[];
};

function readAccepted(value: unknown): AgentToolCall[] {
  if (!Array.isArray(value)) throw new Error('Expected accepted Agent tools');
  return value.map((entry) => {
    const call = object(entry);
    return { name: string(call.name), input: object(call.input) };
  });
}

function readReturned(value: unknown): ReturnedRound {
  const data = object(value, 'Returned Agent round');
  const workspace = string(data.workspace);
  if (!/^agent-task-[a-zA-Z0-9]{6}$/.test(workspace))
    throw new Error('Invalid returned Agent workspace');
  if (typeof data.text !== 'string')
    throw new Error('Expected returned Agent text');
  return {
    traceAttemptId: string(data.traceAttemptId),
    text: data.text,
    workspace,
    accepted: readAccepted(data.accepted),
    ...(data.sessionId === undefined
      ? {}
      : { sessionId: string(data.sessionId) }),
    ...(data.captured === undefined
      ? {}
      : { captured: parseEditSnapshotItems(data.captured) }),
  };
}

function readCheckpoint(value: unknown): Checkpoint {
  const checkpoint = object(value, 'Agent checkpoint');
  const session =
    checkpoint.session === undefined
      ? undefined
      : object(checkpoint.session, 'Agent checkpoint session');
  return {
    workspaceRef: string(checkpoint.workspaceRef),
    directories: strings(checkpoint.directories),
    accepted: readAccepted(checkpoint.accepted),
    missing: string(checkpoint.missing),
    ...(checkpoint.files === undefined
      ? {}
      : { files: parseEditSnapshotItems(checkpoint.files) }),
    ...(session
      ? {
          session: {
            id: string(session.id),
            workspace: string(session.workspace),
          },
        }
      : {}),
  };
}

export async function deliverAgentTask(
  operation: Pick<Operation, 'execute'>,
  request: AdmittedAgentInput,
  context: RuntimeContext,
): Promise<JsonObject> {
  const { signal, agentDelivery } = context;
  const configuredLimit = agentSupplementLimit(agentDelivery?.maxSupplements);
  const terminal =
    agentDelivery && terminalAgentTool in agentDelivery
      ? string(agentDelivery[terminalAgentTool])
      : undefined;
  const scopedTools = activeTools(context);
  const configuredKey =
    agentDeliveryKey in context ? context[agentDeliveryKey] : undefined;
  const journalKey =
    configuredKey === undefined
      ? context.callId
      : string(configuredKey, 'Agent delivery journal key');
  const { cwd, capture = [], ...task } = request;
  const validateFiles =
    capture.length > 0 && agentDelivery?.validateFile !== undefined;
  if (
    capture.length &&
    (request.role ||
      capture.some((path) =>
        capture.some((other) => other.startsWith(path + '/')),
      ))
  )
    throw new Error(
      'Agent capture requires a main task and nonoverlapping paths',
    );
  const tools = new Map<string, (input: unknown) => void>();
  for (const tool of request.tools ?? []) {
    if (tools.has(tool.name))
      throw new Error(`Duplicate Agent tool ${tool.name}`);
    const label = `Agent tool ${tool.name}`;
    validateSchemaDefinition(tool.inputSchema, label);
    tools.set(tool.name, compileSchema(tool.inputSchema, label));
  }
  signal.throwIfAborted();
  const inputProjectRef = request.role
    ? (await captureAgentDirectory(context, cwd, [])).workspaceRef
    : `artifact:${basename(dirname(cwd))}`;
  const identity = {
    experimentId: context.experimentId,
    taskDigest: digest({
      ...replayInput(task, guidanceForReplay(context)),
      capture,
      inputProjectRef,
    }),
  };
  const saved = await optionalFact(context.facts, 'agent-delivery', journalKey);
  if (
    saved &&
    (saved.experimentId !== identity.experimentId ||
      saved.taskDigest !== identity.taskDigest)
  )
    throw new Error('Agent delivery recovery identity mismatch');
  if (saved?.phase === 'running')
    throw Object.assign(
      new Error(
        'Previous Agent round did not settle; outcome remains unconfirmed',
      ),
      { status: 'unknown' },
    );
  // A resumed call cannot acquire a fresh allowance by changing options.
  const savedLimit = agentSupplementLimit(saved?.maxSupplements);
  let maxSupplements = Math.min(configuredLimit, savedLimit);
  const save = async (
    value: JsonObject,
    calls?: AgentToolCall[],
  ): Promise<void> => {
    const receipt =
      terminal && value.phase !== 'running'
        ? scopedTools?.checkpoint?.(
            calls?.find((call) => call.name === terminal)?.input,
          )
        : undefined;
    const record = {
      ...value,
      ...identity,
      maxSupplements,
      ...(receipt ? { toolReceipt: receipt } : {}),
    };
    const metrics = scopedTools?.deliveryMetrics;
    const started = performance.now();
    await persistFact(context.facts, 'agent-delivery', journalKey, record);
    if (metrics) {
      metrics.journalMs += performance.now() - started;
      metrics.journalWrites++;
      metrics.journalBytes += Buffer.byteLength(JSON.stringify(record));
    }
  };
  if (saved?.toolReceipt !== undefined)
    scopedTools?.restoreReceipt?.(
      object(saved.toolReceipt, 'Agent tool receipt'),
    );
  if (saved?.phase === 'sealed') {
    const result = object(saved.result, 'Sealed Agent delivery');
    if (capture.length) {
      const snapshotRef = await context.artifacts.putJson(
        object(saved.snapshot, 'Sealed Agent edit snapshot'),
      );
      await verifyEditSnapshot(context, snapshotRef);
      result.snapshotRef = snapshotRef;
    }
    signal.throwIfAborted();
    return result;
  }
  if (sealedAgentReplay in context && context[sealedAgentReplay])
    throw new Error('Sealed Agent delivery is no longer available for replay');
  let returned =
    saved?.phase === 'returned' ? readReturned(saved.returned) : undefined;
  let round = 0;
  let checkpoint: Checkpoint | undefined;
  if (saved) {
    if (
      (!returned && saved.phase !== 'settled') ||
      typeof saved.nextRound !== 'number' ||
      !Number.isInteger(saved.nextRound) ||
      saved.nextRound < 0 ||
      saved.nextRound > savedLimit + (returned ? 0 : 1)
    )
      throw new Error('Invalid Agent delivery state');
    round = saved.nextRound;
    // Settle a round that already ran even if the caller lowered the limit.
    if (returned) maxSupplements = Math.max(maxSupplements, round);
    if (saved.checkpoint !== null) {
      checkpoint = readCheckpoint(saved.checkpoint);
      if (checkpoint.directories.some((path) => !capture.includes(path)))
        throw new Error('Unauthorized Agent capture directory in checkpoint');
      if (checkpoint.files && checkpoint.files.length !== capture.length)
        throw new Error('Invalid Agent file checkpoint');
    }
    if (round > 0 && !checkpoint)
      throw new Error('Missing Agent delivery checkpoint');
  }
  const settle = (nextRound: number): Promise<void> =>
    save({
      phase: 'settled',
      nextRound,
      checkpoint: checkpoint ?? null,
    });
  const saveReturned = (reply: ReturnedRound): Promise<void> =>
    save(
      {
        phase: 'returned',
        nextRound: round,
        checkpoint: checkpoint ?? null,
        returned: reply,
      },
      reply.accepted,
    );
  const incomplete = (): AgentDeliveryIncompleteError => {
    const label = maxSupplements === 1 ? 'supplement' : 'supplements';
    return new AgentDeliveryIncompleteError(
      `Agent delivery incomplete after ${maxSupplements} ${label}. ${checkpoint!.missing}`,
    );
  };
  if (!returned && round > maxSupplements) throw incomplete();
  const agentSessionDirectory = await prepareAgentDeliveryDirectory(
    context,
    journalKey,
  );
  let directory = returned
    ? join(agentSessionDirectory, returned.workspace)
    : undefined;
  let preserveWorkspace = false;
  let sealed: 'publishing' | 'published' | undefined;
  try {
    while (returned || round <= maxSupplements) {
      signal.throwIfAborted();
      if (!returned) {
        const session = checkpoint?.session;
        if (!directory || !session || checkpoint?.files || !capture.length) {
          if (directory && !session) await removePrivateTree(directory);
          directory = await reopenEditDirectory(
            agentSessionDirectory,
            session?.workspace,
          );
          if (!directory && checkpoint) delete checkpoint.session;
          directory = await prepareEditAttempt(
            checkpoint?.workspaceRef ?? inputProjectRef,
            checkpoint?.directories ?? capture,
            context,
            agentSessionDirectory,
            directory,
          );
          if (checkpoint?.files)
            await restoreAcceptedEdits(
              context,
              directory,
              capture,
              checkpoint.files,
            );
        }
        const sessionId = checkpoint?.session?.id;
        let message = task.message;
        if (checkpoint) {
          const fixed = checkpoint.files?.flatMap((item, index) =>
            'artifactRef' in item ? [capture[index]!] : [],
          );
          const workspaceInstructions = fixed
            ? `\n\nThe working copy was restored from the original task files. Rejected paths need a fresh repair. Accepted paths and notes are fixed${fixed.length ? ` (${fixed.join(', ')})` : ''}. Leave accepted paths untouched.`
            : '';
          const supplement = `Delivery supplement ${round} of ${maxSupplements}. ${checkpoint.missing}${workspaceInstructions}`;
          message = sessionId
            ? supplement
            : `${task.message}\n\nContinue from the verified workspace checkpoint. Accepted tool calls: ${JSON.stringify(checkpoint.accepted)}.\n\n${supplement}`;
        }
        const accepted: AgentToolCall[] = structuredClone(
          checkpoint?.accepted ?? [],
        );
        signal.throwIfAborted();
        await save({
          phase: 'running',
          round,
          workspace: basename(directory),
          checkpoint: checkpoint ?? null,
        });
        let launched = false;
        let result: JsonObject;
        const traceAttemptId =
          configuredKey === undefined ? context.callId : context.idempotencyKey;
        const workspace = basename(directory);
        try {
          signal.throwIfAborted();
          launched = true;
          result = await executeAgentRound(
            operation,
            {
              ...task,
              cwd: directory,
              message,
              ...(capture.length ? { capture } : {}),
              ...(sessionId ? { sessionId } : {}),
            },
            context.extend({
              agentProject: directory,
              agentSessionDirectory,
              [deliverySupplement]: round > 0,
            }),
            tools,
            accepted,
            terminal
              ? {
                  name: terminal,
                  // Persist before acknowledging the final tool. A lost text reply
                  // cannot force a second submission or repeat a confirmed edit.
                  async confirm(calls) {
                    // A failed write may already be durable. Do not overwrite
                    // either a running or a returned journal with a fresh retry.
                    returned = {
                      traceAttemptId,
                      text: '',
                      workspace,
                      accepted: calls,
                    };
                    await saveReturned(returned);
                  },
                }
              : undefined,
          );
          if (typeof result.text !== 'string')
            throw new Error('Agent reply text must be a string');
        } catch (error) {
          if (returned) throw error;
          if (isUnknownOutcome(error)) {
            preserveWorkspace = true;
            throw error;
          }
          const deadSession =
            sessionId !== undefined &&
            error instanceof AgentSessionUnavailableError;
          if (launched && checkpoint) delete checkpoint.session;
          await settle(
            launched && round > 0 && !deadSession ? round + 1 : round,
          );
          signal.throwIfAborted();
          if (!deadSession) throw error;
          continue;
        }
        const confirmed = returned !== undefined;
        returned = {
          traceAttemptId,
          text: result.text,
          workspace,
          accepted,
          ...(typeof result.sessionId === 'string' && result.sessionId
            ? { sessionId: result.sessionId }
            : {}),
        };
        if (!confirmed) await saveReturned(returned);
      }

      signal.throwIfAborted();
      const { text, accepted } = returned;
      const workspace = join(agentSessionDirectory, returned.workspace);
      let missing = await agentDelivery?.missingDelivery?.(
        structuredClone(accepted),
        text,
        signal,
      );
      let items: EditSnapshotItem[] | undefined;
      if (
        capture.length &&
        (validateFiles || checkpoint?.files || missing === undefined)
      ) {
        if (!returned.captured) {
          returned.captured = await captureEditItems(
            context,
            workspace,
            capture,
            text,
            checkpoint?.files,
          );
          // Domain preflight may require an unavailable Application or store. Freeze its inputs first.
          await saveReturned(returned);
        }
        if (returned.captured.length !== capture.length)
          throw new Error('Invalid returned Agent capture');
        items = [...returned.captured];
        const rejected: string[] = [];
        for (const [index, captured] of items.entries()) {
          const path = capture[index]!;
          const prior = checkpoint?.files?.[index];
          if (prior && 'artifactRef' in prior) continue;
          let item = captured;
          if ('artifactRef' in item && agentDelivery?.validateFile) {
            try {
              await agentDelivery.validateFile(path, item.artifactRef, signal);
            } catch (error) {
              signal.throwIfAborted();
              if (!(error instanceof OperationRejectedError)) throw error;
              item = { error: error.message };
              items[index] = item;
            }
          }
          if ('error' in item) rejected.push(path + ': ' + item.error);
        }
        if (validateFiles && rejected.length && round < maxSupplements)
          missing = [missing, ...rejected].filter(Boolean).join('\n');
      }
      signal.throwIfAborted();
      if (missing === undefined) {
        const output = {
          text,
          ...((request.tools ?? []).some(
            (tool) => !activeTools(context)?.handles(tool.name),
          )
            ? { toolCalls: accepted }
            : {}),
        };
        const manifest = items && {
          kind: 'agent-edit-snapshot',
          inputProjectRef,
          paths: capture,
          experimentId: context.experimentId,
          callId: context.callId,
          text,
          items: items.map((item) =>
            'artifactRef' in item
              ? {
                  artifactRef: item.artifactRef,
                  reason: item.reason,
                  ...(item.noteError ? { noteError: item.noteError } : {}),
                }
              : item,
          ),
        };
        // Record the complete delivery before publishing its content-addressed manifest.
        await save(
          {
            phase: 'sealed',
            traceAttemptId: returned.traceAttemptId,
            result: output,
            ...(manifest ? { snapshot: manifest } : {}),
          },
          accepted,
        );
        sealed = 'publishing';
        checkpoint = undefined;
        returned = undefined;
        const snapshotRef = manifest
          ? await context.artifacts.putJson(manifest)
          : undefined;
        signal.throwIfAborted();
        sealed = 'published';
        return snapshotRef ? { ...output, snapshotRef } : output;
      }
      checkpoint = {
        ...(!capture.length || items
          ? {
              workspaceRef: inputProjectRef,
              directories: capture,
              ...(items ? { files: items } : {}),
            }
          : await captureAgentDirectory(context, workspace, capture)),
        accepted,
        missing: missing || 'Required delivery is missing.',
        ...(returned.sessionId
          ? {
              session: {
                id: returned.sessionId,
                workspace: returned.workspace,
              },
            }
          : {}),
      };
      await settle(++round);
      returned = undefined;
    }
    throw incomplete();
  } catch (error) {
    if (returned && error instanceof ArtifactAdmissionError) {
      // Rejected settings must never be reopened as a returned edit. Keep the
      // last admitted checkpoint and let normal cleanup remove this task copy.
      returned = undefined;
      if (checkpoint) delete checkpoint.session;
      await settle(round);
    }
    throw error;
  } finally {
    if (sealed) {
      const code = await removeSealedSession(agentSessionDirectory).catch(
        (error: unknown) => {
          // Keep a publication or cancellation failure as the primary error.
          if (sealed === 'published' && !signal.aborted) throw error;
          return error instanceof Error &&
            'code' in error &&
            typeof error.code === 'string'
            ? error.code
            : 'CLEANUP_FAILED';
        },
      );
      if (code)
        logger.warn(
          'Could not remove agent-delivery/{owner} after sealing {callId} ({code})',
          {
            experimentId: context.experimentId,
            callId: context.callId,
            owner: basename(agentSessionDirectory),
            code,
          },
        );
      if (sealed === 'published') signal.throwIfAborted();
    } else if (!preserveWorkspace && !returned) {
      if (directory) await removePrivateTree(directory);
      if (!checkpoint?.session || round > maxSupplements)
        await removePrivateTree(agentSessionDirectory);
    }
  }
}
