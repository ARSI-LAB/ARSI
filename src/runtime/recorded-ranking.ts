import type { JsonObject } from '../contracts/index.js';
import { recordedOperatorbenchContract } from '../contracts/plugin-types/operatorbench.js';
import { object, string } from '../shared/json.js';

/** Bind the recorded contract only on request. The original Policy and strict public plugin contract stay unchanged. */
export function prepareRecordedRanking(
  policy: JsonObject,
  bindings: JsonObject,
): void {
  const evaluator = object(bindings.evaluator ?? {});
  if (
    evaluator.plugin !== undefined &&
    evaluator.plugin !== 'evaluator.operatorbench' &&
    evaluator.plugin !== 'evaluator.operatorbench-recorded'
  )
    return;
  const task = object(object(evaluator.config ?? {}).task ?? {});
  if (task.recordedRanking !== true) return;
  const selector = object(bindings.selector ?? {});
  if (
    selector.plugin === 'selector.metric' &&
    object(selector.config ?? {}).itemId !== undefined
  )
    throw new Error(
      'Recorded ranking compares the entire workload. Remove bindings.selector.config.itemId.',
    );
  const defaults = object(object(object(policy.defaults).bindings).evaluator);
  defaults.plugin = 'evaluator.operatorbench-recorded';
  evaluator.plugin = defaults.plugin;
  const requirement = object(object(policy.require).evaluator);
  requirement.contract = recordedOperatorbenchContract.id;
  // Bind the diagnostic mode too. The resume shape check protects checkpointed measurements.
  if (task.profileLayouts === undefined) task.profileLayouts = false;
  requirement.binding_schema = {
    type: 'object',
    properties: {
      config: {
        type: 'object',
        properties: {
          task: {
            type: 'object',
            properties: { profileLayouts: { const: task.profileLayouts } },
          },
        },
      },
    },
  };

  const pending = new Map([
    ['evaluate', '${{ state.baselineMeasurement }}'],
    ['repair_evaluate', '${{ state.baselineMeasurement }}'],
    ['metrics_evaluate', '${{ state.metricIncumbent }}'],
    ['metrics_repair_evaluate', '${{ state.metricIncumbent }}'],
    ['evaluate_final', '${{ steps.full_call_baseline.output.measurementRef }}'],
  ]);
  function visit(block: JsonObject): void {
    if (!Array.isArray(block.steps)) return;
    for (const raw of block.steps) {
      const step = object(raw);
      if (step.type === 'if') {
        visit(object(step.then));
        if (step.else) visit(object(step.else));
      } else if (step.type === 'loop' || step.type === 'foreach') visit(step);
      else if (step.type === 'invoke' && step.use === 'evaluator') {
        const id = string(step.id);
        const input = object(step.with);
        if (
          input.action === 'profile' ||
          id === 'evaluate_baseline' ||
          id === 'full_call_baseline'
        )
          continue;
        const control = pending.get(id);
        if (
          !control ||
          input.action !== (id === 'evaluate_final' ? 'full-call' : 'evaluate')
        )
          throw new Error('Unexpected recorded evaluation step: ' + id);
        input.pairedIncumbentMeasurementRef = control;
        pending.delete(id);
      }
    }
  }
  visit(policy);
  if (pending.size)
    throw new Error(
      'Missing recorded evaluation steps: ' + [...pending.keys()].join(', '),
    );
}
