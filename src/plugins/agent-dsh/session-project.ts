import { cp, mkdir, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type {
  AgentInput,
  AgentOutput,
  RuntimeContext,
} from '../../contracts/index.js';
import { digest } from '../../shared/json.js';
import { isUnknownOutcome } from '../../shared/errors.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { removePrivateTree } from '../../shared/remove-private-tree.js';

function selectedSession(options: string[]): string | undefined {
  for (let index = options.length - 1; index >= 0; index--) {
    const arg = options[index]!;
    if (arg === '--session-id') return options[index + 1];
    if (arg.startsWith('--session-id='))
      return arg.slice('--session-id='.length);
  }
}

/** DSH records the absolute cwd on session creation and requires it again on adoption. */
export async function withDshSessionProject(
  request: AgentInput,
  options: string[],
  context: RuntimeContext,
  run: (
    directory: string,
    remember?: (sessionId: string) => Promise<void>,
  ) => Promise<AgentOutput>,
): Promise<AgentOutput> {
  if (request.capture?.length) return run(request.cwd);
  const selected = request.sessionId ?? selectedSession(options);
  let recordedKey: string | undefined;
  if (selected) {
    // Forward unindexed Recipe selectors so DSH can report native adoption errors.
    const saved = await optionalFact(
      context.facts,
      'dsh-session-projects',
      digest(selected),
    );
    if (saved) {
      if (typeof saved.key !== 'string' || !/^[a-f0-9]{64}$/.test(saved.key))
        throw new Error('Invalid DSH session project key');
      recordedKey = saved.key;
    }
  }
  const key = recordedKey ?? digest(selected ?? randomUUID());
  const root = join(
    await realpath(context.dataDirectory),
    'dsh-session-projects',
  );
  const verifyRoot = async (): Promise<void> => {
    if ((await realpath(root)) !== root)
      throw new Error('DSH session project root must be a regular directory');
  };
  await mkdir(root, { recursive: true, mode: 0o700 });
  await verifyRoot();
  const owner = join(root, key);
  const directory = join(owner, 'project');
  try {
    // Exclusive creation also prevents adoption while a previous process is unconfirmed.
    await mkdir(owner, { mode: 0o700 });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
      throw new Error('DSH session workspace is in use', { cause: error });
    throw error;
  }
  let unconfirmed = false;
  try {
    await cp(request.cwd, directory, { recursive: true });
    context.signal.throwIfAborted();
    const remember = recordedKey
      ? undefined
      : (id: string) =>
          context.facts.write('dsh-session-projects', digest(id), { key });
    return await run(directory, remember).catch((error: unknown) => {
      unconfirmed = isUnknownOutcome(error);
      throw error;
    });
  } finally {
    if (!unconfirmed) {
      await verifyRoot();
      await removePrivateTree(owner);
    }
  }
}
