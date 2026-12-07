import { agentContract } from '../../contracts/plugin-types/agent.js';
import type { Policy } from '../policy/policy.js';
import type { Registry } from '../registry/index.js';
import { Binding } from './binding.js';

/** An omitted reference selects the sole declared Agent, if there is one. */
export function selectAgentRef(
  policy: Policy,
  ref: unknown,
  field: string,
): string | undefined {
  if (ref !== undefined) {
    if (
      typeof ref !== 'string' ||
      policy.requirements[ref]?.id !== agentContract.id
    )
      throw new Error(field + ' must select a declared contract.agent binding');
    return ref;
  }
  const agents = Object.entries(policy.requirements).filter(
    ([, contract]) => contract.id === agentContract.id,
  );
  return agents.length === 1 ? agents[0]![0] : undefined;
}

export function defaultAgentBinding(
  name: string,
  registry: Registry,
  directory: string,
): Binding {
  return Binding.resolve({
    name,
    required: agentContract,
    registry,
    override: { declaration: { plugin: 'agent.pi' }, directory },
  });
}
