import { dirname, resolve } from 'node:path';
import type { JsonObject } from '../../contracts/json.js';
import { object, string } from '../../shared/json.js';
import { readYaml } from '../../shared/yaml.js';
import {
  harnessCredentials,
  harnessEvaluator,
} from '../../plugins/shared/evaluator-adapter/harness-credentials.js';
import { shorthandIdentity } from './greedy-recipe.js';

// Undefined means the Recipe is outside Harness Evaluator admission.
// An empty set still protects a Harness using native login.
export function credentialReferences(raw: JsonObject) {
  if (shorthandIdentity(raw)) return harnessCredentials(raw.evaluation);
  const evaluator = harnessEvaluator(raw);
  if (evaluator) return harnessCredentials(evaluator.config);
}

// Only a Harness Evaluator lock may extend the protected aliases on resume.
export function lockedCredentials(lock: JsonObject) {
  const names = credentialReferences(object(lock.recipe));
  if (names && Array.isArray(lock.credentialVariables))
    for (const key of lock.credentialVariables) names.add(string(key));
  return names;
}

/** Check the local template before staging resources or saving Watchdog settings. */
export async function recipeCredentials(
  raw: JsonObject,
  recipePath: string,
  requireTemplate = false,
) {
  if (!shorthandIdentity(raw) || typeof raw.evaluation !== 'string')
    return credentialReferences(raw);
  try {
    return harnessCredentials(
      await readYaml(resolve(dirname(recipePath), raw.evaluation)),
    );
  } catch (error) {
    // Let startup diagnose a missing template, but never admit overrides blind.
    if (requireTemplate || (error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error;
    return new Set<string>();
  }
}
