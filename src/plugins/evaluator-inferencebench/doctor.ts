import type { DoctorContext, OperationDoctor } from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
import { plain } from '../shared/evaluator-adapter/data.js';
import { sdkDoctorRules } from '../shared/evaluator-adapter/doctor.js';
import type {
  SdkCheckDeferral,
  SdkDoctorRunner,
} from '../shared/evaluator-adapter/doctor-sdk.js';
import { prepareEvaluationConfig } from './service.js';

const deferApplicationEndpointProbe: SdkCheckDeferral = (check) => {
  if (
    check.status !== 'failed' ||
    check.name !== 'Load generator: model service and workload inputs' ||
    !/(?:URLError|Connection refused|timed out|Network is unreachable|Temporary failure in name resolution|Name or service not known)/iu.test(
      check.detail,
    )
  )
    return undefined;
  return {
    status: 'not-checked',
    detail:
      'The Application starts and health-checks the model endpoint after doctor. ' +
      `Endpoint reachability is deferred; workload toolchain checks remain active. Native detail: ${check.detail}`,
  };
};

function prepareInferencebenchConfig(
  context: DoctorContext,
): SdkEvaluatorConfig {
  if (
    ['application.agentbundle', 'application.kernel'].includes(
      context.recipe.application.pluginId,
    )
  )
    throw new Error(
      'evaluator.inferencebench requires an Application with the inference-endpoint capability.',
    );
  const endpoint = plain(context.recipe.application.config.endpoint);
  const credentials = plain(context.recipe.application.config.credentials);
  return prepareEvaluationConfig(context.binding.config, {
    execution: {
      model: string(endpoint.model, 'application.config.endpoint.model'),
      baseUrl: 'http://127.0.0.1:1',
      ...(typeof credentials.apiKeyEnv === 'string'
        ? { credentialRef: credentials.apiKeyEnv }
        : {}),
    },
    directory: context.directory,
  });
}

export function createInferencebenchDoctor(
  run?: SdkDoctorRunner,
): OperationDoctor {
  return (context) => [
    ...sdkDoctorRules(
      context,
      prepareInferencebenchConfig,
      run,
      deferApplicationEndpointProbe,
    ),
    {
      id: 'inference-endpoint',
      reason:
        'The Application creates the endpoint during execution; SDK doctor used a placeholder without establishing service readiness.',
    },
  ];
}

export const inferencebenchDoctor = createInferencebenchDoctor();
