import type { RecipeDeclaration } from '../../contracts/recipe.js';
import type { Binding } from './binding.js';
import type { ReflectionConfig } from '../evolution/schema.js';
import { resolvePluginGrants } from '../evolution/plugin-grants.js';
import type { Registry } from '../registry/index.js';
import { digest, freezeSnapshot } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import {
  processIsolation,
  requireIsolation,
} from '../services/plugin-execution/isolation.js';
export type TrustOptions = Pick<
  RecipeDeclaration,
  'pluginRuntime' | 'evaluationProtocol' | 'evolutionScope'
>;
type TrustInput = {
  options: TrustOptions;
  bindings: Readonly<Record<string, Binding>>;
  reflection?: ReflectionConfig;
  registry: Registry;
  memory?: string;
};
export type TrustLock = NonNullable<ReturnType<typeof resolveTrustLock>>;
export function resolveTrustLock({
  options,
  bindings,
  reflection,
  registry,
  memory,
}: TrustInput) {
  const {
    pluginRuntime: runtime,
    evaluationProtocol: protocol,
    evolutionScope: scope,
  } = options;
  if (!runtime && !scope && !protocol && !reflection?.plugins) return;
  const isolation = runtime ? processIsolation() : undefined;
  if (runtime && isolation) requireIsolation(runtime.execution, isolation);
  const plugins = Object.fromEntries(
    Object.entries(bindings).map(([key, b]) => [key, b.pluginId]),
  );
  if (memory) plugins.memory = memory;
  const official = protocol?.evaluator.plugin;
  if (protocol) {
    const tasks = Object.values(protocol.splits).flat();
    if (new Set(tasks).size !== tasks.length)
      throw new Error('evaluationProtocol.splits must be disjoint');
    const [low, high] = protocol.scoring.range;
    if (low >= high)
      throw new Error('evaluationProtocol.scoring.range must increase');
    if (Object.values(plugins).includes(protocol.evaluator.plugin))
      throw new Error('Official evaluator cannot be a Policy binding');
    const evaluator = registry.get(protocol.evaluator.plugin);
    validate(
      evaluator.configSchema,
      protocol.evaluator.config,
      'evaluationProtocol.evaluator.config',
    );
  }
  const grants = resolvePluginGrants({
    plugins,
    runtime,
    scope,
    reflection,
    official,
  });
  const state = {
    version: 1,
    grants,
    identities: Object.fromEntries(
      grants.immutable.map((name) => [name, registry.identity(plugins[name])]),
    ),
    ...(isolation ? { isolation } : {}),
    ...(official ? { evaluator: registry.identity(official) } : {}),
    optionsDigest: digest(options),
  };
  return freezeSnapshot({ ...state, digest: digest(state) });
}
