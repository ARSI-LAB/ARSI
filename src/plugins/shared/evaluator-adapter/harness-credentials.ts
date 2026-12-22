import {
  checkCredentialUrl,
  collectCredentialReferences,
  isCredentialName,
} from 'arsi-evaluator';
import type { JsonObject } from '../../../contracts/json.js';
import { object } from '../../../shared/json.js';

const applicationId = 'application.harness';
const evaluatorId = 'evaluator.agentbench';

export function isHarnessEvaluation(application: unknown, evaluator: unknown) {
  return application === applicationId && evaluator === evaluatorId;
}

// Identify the binding before resolving the Solver, build or resource inputs.
export function harnessEvaluator(recipe: JsonObject) {
  const app = object(recipe.application ?? {});
  if (app.plugin !== applicationId) return;
  const evaluator = object(object(recipe.bindings ?? {}).evaluator ?? {});
  if (evaluator.plugin === evaluatorId) return evaluator;
}

export { collectCredentialReferences as harnessCredentials };

// Even native authentication with no explicit references needs override checks.
export function checkHarnessOverrides(
  environment: JsonObject,
  protectedNames: Iterable<string>,
) {
  const canonical = (name: string) =>
    process.platform === 'win32' ? name.toUpperCase() : name;
  const names = new Set([...protectedNames].map(canonical));
  for (const [key, value] of Object.entries(environment)) {
    if (names.has(canonical(key)) || isCredentialName(key))
      throw new Error('Watchdog cannot override an authentication credential');
    if (typeof value === 'string')
      checkCredentialUrl(value, 'Watchdog environment');
  }
}
