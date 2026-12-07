import type {
  ApplicationActions,
  RuntimeContext,
} from '../../src/contracts/index.js';

async function unused(): Promise<never> {
  throw new Error('Unexpected Application action');
}

export const unusedApplicationActions = {
  initialize: unused,
  validate: unused,
  commit: unused,
  acquire: unused,
  release: unused,
} satisfies ApplicationActions<void>;

export async function initializeEmptyApplication(
  _input: Parameters<ApplicationActions['initialize']>[0],
  context: RuntimeContext,
): ReturnType<ApplicationActions['initialize']> {
  const artifact = await context.artifacts.putJson({
    kind: 'file-tree',
    files: [],
  });
  return {
    action: 'initialize',
    target: {},
    capabilities: [],
    initialCandidateRef: await context.recordCandidate(artifact, null),
  };
}
