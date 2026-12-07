import { applicationOperation } from '../../contracts/plugin-types/application.js';
import {
  applicationContract,
  type ApplicationActions,
  type ApplicationDefinition,
  type ApplicationInput,
  type ApplicationOutput,
  type JsonObject,
  type OperationDefinition,
} from '../../contracts/index.js';
import { digest } from '../../shared/json.js';

export function applicationPlugin<C extends JsonObject, State>(
  definition: ApplicationDefinition<C, State>,
): OperationDefinition<ApplicationInput, ApplicationOutput, C> {
  const { id, description, configSchema, actions, dispose } = definition;
  const keys = [
    'id',
    'description',
    'configSchema',
    'implementationDigest',
    'actions',
    'create',
    'dispose',
  ];
  for (const key of Object.keys(definition)) {
    if (!keys.includes(key))
      throw new Error(`Application ${id}: unknown field ${key}`);
  }
  const registeredActions = {
    initialize: actions?.initialize,
    validate: actions?.validate,
    commit: actions?.commit,
    acquire: actions?.acquire,
    release: actions?.release,
  } satisfies ApplicationActions<State>;
  const handlerSources: Record<string, string> = {};
  for (const [action, handler] of Object.entries(registeredActions)) {
    if (typeof handler !== 'function')
      throw new Error(`Application ${id}: missing handler for ${action}`);
    handlerSources[action] = Function.prototype.toString.call(handler);
  }
  for (const action of Object.keys(actions)) {
    if (!Object.hasOwn(registeredActions, action))
      throw new Error(`Application ${id}: unknown action ${action}`);
  }
  for (const name of ['create', 'dispose'] as const) {
    if (
      definition[name] !== undefined &&
      typeof definition[name] !== 'function'
    )
      throw new Error(`Application ${id}: ${name} must be a function`);
  }
  const createState = definition.create;
  return {
    id,
    description,
    configSchema,
    contract: applicationContract,
    async create(config, context) {
      // Only a void state allows the definition to omit its factory.
      const state = (await createState?.(config, context)) as State;
      return applicationOperation(registeredActions, state, dispose);
    },
    implementationDigest:
      definition.implementationDigest ??
      digest({
        create: definition.create?.toString() ?? null,
        actions: handlerSources,
        dispose: dispose?.toString() ?? null,
      }),
  };
}
