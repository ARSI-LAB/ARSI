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
  parseEditSnapshotItems,
  prepareAgentDeliveryDirectory,
  prepareEditAttempt,
  readEditSnapshot,
  restoreAcceptedEdits,
  type EditSnapshotItem,
} from './edit-snapshot.js';

const maxSupplements = 3;

type Checkpoint = {
  workspaceRef: string;
  directories: string[];
  accepted: AgentToolCall[];
  missing: string;
  files?: EditSnapshotItem[];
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
  const validateFiles =
    capture.length > 0 && agentDelivery?.validateFile !== undefined;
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
    while (round <= maxSupplements) {
      signal.throwIfAborted();
      if (!directory || !sessionId || checkpoint?.files || !capture.length) {
        const session = checkpoint?.session;
        const projectRef = checkpoint?.workspaceRef ?? inputProjectRef;
        const paths = checkpoint?.directories ?? capture;
        if (directory && !session)
          await rm(directory, { recursive: true, force: true });
        directory = session
          ? await prepareEditAttempt(
              projectRef,
              paths,
              context,
              agentSessionDirectory,
              session.workspace,
            )
          : undefined;
        if (!directory) {
          if (checkpoint) delete checkpoint.session;
          directory = await prepareEditAttempt(
            projectRef,
            paths,
            context,
            agentSessionDirectory,
          );
        }
        sessionId = checkpoint?.session?.id;
        if (checkpoint?.files)
          await restoreAcceptedEdits(
            context,
            directory,
            capture,
            checkpoint.files,
          );
      }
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
      let snapshot: Awaited<ReturnType<typeof captureEditSnapshot>> | undefined;
      let missing: string | undefined;
      let nextCheckpoint: Checkpoint | undefined;
      try {
        missing = agentDelivery?.missingDelivery?.(
          structuredClone(accepted),
          result.text,
        );
        if (validateFiles || checkpoint?.files) {
          snapshot = await captureEditSnapshot(
            scope,
            directory,
            capture,
            result.text,
            inputProjectRef,
            checkpoint?.files,
          );
          const rejected = snapshot.items.flatMap((item, index) =>
            'error' in item ? [`${capture[index]}: ${item.error}`] : [],
          );
          if (rejected.length && round < maxSupplements)
            missing = [missing, ...rejected].filter(Boolean).join('\n');
        }
        if (missing !== undefined) {
          const resumed =
            typeof result.sessionId === 'string' && result.sessionId;
          nextCheckpoint = {
            ...(snapshot
              ? {
                  workspaceRef: inputProjectRef,
                  directories: capture,
                  files: snapshot.items,
                }
              : capture.length
                ? await captureAgentDirectory(scope, directory, capture)
                : { workspaceRef: inputProjectRef, directories: [] }),
            accepted,
            missing: missing || 'Required delivery is missing.',
            ...(resumed
              ? { session: { id: resumed, workspace: basename(directory) } }
              : {}),
          };
        } else if (capture.length && !snapshot) {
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
        const manifest = snapshot && {
          ...snapshot,
          items: snapshot.items.map((item) =>
            'artifactRef' in item
              ? { artifactRef: item.artifactRef, reason: item.reason }
              : item,
          ),
        };
        // Record the complete delivery before publishing its content-addressed manifest.
        await save({
          phase: 'sealed',
          result: output,
          ...(manifest ? { snapshot: manifest } : {}),
        });
        checkpoint = undefined;
        const snapshotRef = manifest
          ? await context.artifacts.putJson(manifest)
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
