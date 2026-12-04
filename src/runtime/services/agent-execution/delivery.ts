import { rm } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type {
  JsonObject,
  JsonValue,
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
} from '../../../contracts/runtime/errors.js';
import { digest, object, string, strings } from '../../../shared/json.js';
import {
  compileSchema,
  validateSchemaDefinition,
} from '../../../shared/schema.js';
import { persistFact } from '../../storage/persistence-error.js';
import { agentDeliveryKey } from './delivery-key.js';
import {
  captureAgentDirectory,
  captureEditSnapshot,
  prepareAgentDeliveryDirectory,
  prepareEditAttempt,
  readEditSnapshot,
} from './edit-snapshot.js';

const maxSupplements = 3;

type Checkpoint = {
  workspaceRef: string;
  directories: string[];
  accepted: AgentToolCall[];
  missing: string;
  session?: { id: string; workspace: string };
};

function unconfirmed(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'status' in error &&
      error.status === 'unknown',
  );
}

function readCheckpoint(value: unknown): Checkpoint {
  const checkpoint = object(value, 'Agent checkpoint');
  if (!Array.isArray(checkpoint.accepted))
    throw new Error('Agent checkpoint: expected accepted tool calls');
  const session =
    checkpoint.session === undefined
      ? undefined
      : object(checkpoint.session, 'Agent checkpoint session');
  return {
    workspaceRef: string(checkpoint.workspaceRef),
    directories: strings(checkpoint.directories),
    accepted: checkpoint.accepted.map((value) => {
      const call = object(value);
      return { name: string(call.name), input: object(call.input) };
    }),
    missing: string(checkpoint.missing),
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
  operation: Operation,
  request: AgentInput,
  context: RuntimeContext,
): Promise<JsonObject> {
  const { signal, agentDelivery } = context;
  const configuredKey =
    agentDeliveryKey in context ? context[agentDeliveryKey] : undefined;
  const journalKey =
    configuredKey === undefined
      ? context.callId
      : string(configuredKey, 'Agent delivery journal key');
  const { cwd, capture = [], sessionId: requestedSession, ...task } = request;
  if (requestedSession !== undefined)
    throw new Error('Agent sessions can only be resumed by the Runtime');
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
    taskDigest: digest({ ...task, capture, inputProjectRef }),
  };
  const save = (value: JsonObject): Promise<void> =>
    persistFact(context.facts, 'agent-delivery', journalKey, {
      ...value,
      ...identity,
    });
  let saved: JsonObject | undefined;
  try {
    saved = await context.facts.read('agent-delivery', journalKey);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
  }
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
  if (saved?.phase === 'sealed') {
    const result = object(saved.result, 'Sealed Agent delivery');
    if (capture.length) {
      const snapshotRef = await context.artifacts.putJson(
        object(saved.snapshot, 'Sealed Agent edit snapshot'),
      );
      await readEditSnapshot(context, snapshotRef);
      result.snapshotRef = snapshotRef;
    }
    signal.throwIfAborted();
    return result;
  }
  let round = 0;
  let checkpoint: Checkpoint | undefined;
  if (saved) {
    if (
      saved.phase !== 'settled' ||
      typeof saved.nextRound !== 'number' ||
      !Number.isInteger(saved.nextRound) ||
      saved.nextRound < 0 ||
      saved.nextRound > maxSupplements + 1
    )
      throw new Error('Invalid Agent delivery state');
    round = saved.nextRound;
    if (saved.checkpoint !== null) {
      checkpoint = readCheckpoint(saved.checkpoint);
      if (checkpoint.directories.some((path) => !capture.includes(path)))
        throw new Error('Unauthorized Agent capture directory in checkpoint');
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
  if (round > maxSupplements)
    throw new AgentDeliveryIncompleteError(
      `Agent delivery incomplete after ${maxSupplements} supplements. ${checkpoint!.missing}`,
    );
  const agentSessionDirectory = await prepareAgentDeliveryDirectory(
    context,
    journalKey,
  );
  let directory: string | undefined;
  let sessionId: string | undefined;
  let preserveWorkspace = false;
  try {
    if (checkpoint?.session) {
      directory = await prepareEditAttempt(
        checkpoint.workspaceRef,
        checkpoint.directories,
        context,
        agentSessionDirectory,
        checkpoint.session.workspace,
      );
      if (directory) sessionId = checkpoint.session.id;
      else delete checkpoint.session;
    }
    while (round <= maxSupplements) {
      signal.throwIfAborted();
      if (!directory || !sessionId) {
        if (directory) await rm(directory, { recursive: true, force: true });
        directory = await prepareEditAttempt(
          checkpoint?.workspaceRef ?? inputProjectRef,
          checkpoint?.directories ?? capture,
          context,
          agentSessionDirectory,
        );
      }
      let message = task.message;
      if (checkpoint) {
        const supplement = `Delivery supplement ${round} of ${maxSupplements}. ${checkpoint.missing}`;
        message = sessionId
          ? supplement
          : `${task.message}\n\nContinue from the verified workspace checkpoint. Accepted tool calls: ${JSON.stringify(checkpoint.accepted)}.\n\n${supplement}`;
      }
      const accepted: AgentToolCall[] = structuredClone(
        checkpoint?.accepted ?? [],
      );
      let accepting = true;
      let pending = Promise.resolve();
      const callAgentTool = (
        name: string,
        input: JsonObject,
      ): Promise<JsonValue> => {
        if (!accepting)
          return Promise.reject(new Error('Agent round has settled'));
        const previous = pending;
        const delivery = (async () => {
          const data = object(structuredClone(input), 'Agent tool input');
          await previous;
          signal.throwIfAborted();
          const validate = tools.get(name);
          if (!validate) throw new Error(`Unknown Agent tool ${name}`);
          validate(data);
          const outcome = await agentDelivery?.validateTool?.(
            name,
            structuredClone(data),
            structuredClone(accepted),
          );
          signal.throwIfAborted();
          if (outcome !== 'already-accepted')
            accepted.push({ name, input: data });
          return { accepted: true };
        })();
        pending = delivery.then(
          () => undefined,
          () => undefined,
        );
        return delivery;
      };
      const scope = context.extend({
        agentProject: directory,
        agentSessionDirectory,
        callAgentTool,
      });
      signal.throwIfAborted();
      await save({
        phase: 'running',
        round,
        workspace: basename(directory),
        checkpoint: checkpoint ?? null,
      });
      let launched = false;
      let result: JsonObject;
      try {
        try {
          signal.throwIfAborted();
          launched = true;
          result = object(
            await operation.execute(
              structuredClone({
                ...task,
                cwd: directory,
                message,
                ...(capture.length ? { capture } : {}),
                ...(sessionId ? { sessionId } : {}),
              }),
              scope,
            ),
            'Agent reply',
          );
        } finally {
          accepting = false;
          await pending;
        }
        signal.throwIfAborted();
        if (typeof result.text !== 'string')
          throw new Error('Agent reply text must be a string');
      } catch (error) {
        if (unconfirmed(error)) {
          preserveWorkspace = true;
          throw error;
        }
        const deadSession =
          sessionId !== undefined &&
          error instanceof AgentSessionUnavailableError;
        if (launched && checkpoint) delete checkpoint.session;
        await settle(launched && round > 0 && !deadSession ? round + 1 : round);
        signal.throwIfAborted();
        if (!deadSession) throw error;
        sessionId = undefined;
        continue;
      }
      let snapshot: JsonObject | undefined;
      let missing: string | undefined;
      let nextCheckpoint: Checkpoint | undefined;
      try {
        missing = agentDelivery?.missingDelivery?.(
          structuredClone(accepted),
          result.text,
        );
        if (missing !== undefined) {
          const resumed =
            typeof result.sessionId === 'string' && result.sessionId;
          nextCheckpoint = {
            ...(await captureAgentDirectory(scope, directory, capture)),
            accepted,
            missing: missing || 'Required delivery is missing.',
            ...(resumed
              ? { session: { id: resumed, workspace: basename(directory) } }
              : {}),
          };
        } else if (capture.length) {
          snapshot = await captureEditSnapshot(
            scope,
            directory,
            capture,
            result.text,
            inputProjectRef,
          );
        }
        signal.throwIfAborted();
      } catch (error) {
        if (checkpoint) delete checkpoint.session;
        await settle(round > 0 ? round + 1 : round);
        signal.throwIfAborted();
        throw error;
      }
      if (missing === undefined) {
        const output = {
          text: result.text,
          ...(tools.size ? { toolCalls: accepted } : {}),
        };
        // Record the complete delivery before publishing its content-addressed manifest.
        await save({
          phase: 'sealed',
          result: output,
          ...(snapshot ? { snapshot } : {}),
        });
        checkpoint = undefined;
        const snapshotRef = snapshot
          ? await context.artifacts.putJson(snapshot)
          : undefined;
        signal.throwIfAborted();
        return snapshotRef ? { ...output, snapshotRef } : output;
      }
      checkpoint = nextCheckpoint;
      await settle(++round);
      sessionId = checkpoint?.session?.id;
    }
    throw new AgentDeliveryIncompleteError(
      `Agent delivery incomplete after ${maxSupplements} supplements. ${checkpoint!.missing}`,
    );
  } finally {
    if (!preserveWorkspace) {
      if (directory) await rm(directory, { recursive: true, force: true });
      if (!checkpoint?.session || round > maxSupplements)
        await rm(agentSessionDirectory, { recursive: true, force: true });
    }
  }
}
