import { resolve } from 'node:path';
import { object, string } from '../../shared/json.js';
import type { JsonObject } from '../../contracts/index.js';
import type {
  EvaluatorConfig,
  SdkEvaluatorConfig,
} from '../shared/evaluator-adapter/configuration.js';

export { configSchema } from '../shared/evaluator-adapter/configuration.js';
/** AgentBench requires the Recipe to supply complete SDK services. */
export type AgentbenchConfig = EvaluatorConfig &
  Required<Pick<SdkEvaluatorConfig, 'services'>>;

export function evaluationResources(
  config: JsonObject,
): { pointer: string; reference: string; kind: 'directory' }[] {
  const benchmark = object(config.benchmark ?? {});
  if (benchmark.name !== 'workbuddy') return [];
  const source = object(object(benchmark.config).source, 'WorkBuddy source');
  if (source.kind !== 'local')
    throw new Error(
      'Official WorkBuddy evaluation requires a pinned local source',
    );
  const path = string(source.path);
  const env = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(path);
  const reference = resolve(env ? string(process.env[env[1]!], env[1]!) : path);
  return [
    { pointer: '/benchmark/config/source/path', reference, kind: 'directory' },
  ];
}
