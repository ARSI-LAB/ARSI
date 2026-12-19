import { join } from 'node:path';
import type { DoctorContext, OperationDoctor } from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { runCommand } from '../shared/doctor/process.js';
import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
import { sdkDoctorRules } from '../shared/evaluator-adapter/doctor.js';
import type { SdkDoctorRunner } from '../shared/evaluator-adapter/doctor-sdk.js';
import { readBaselineDirectory } from '../shared/file-application/doctor.js';
import { scanTree } from '../shared/file-application/target.js';
import { kernelSourcePath } from '../shared/kernel-execution.js';
import { loadOperatorTask } from '../shared/operator-task.js';
import { checkRecordedTask } from './schema.js';
import { prepareEvaluationConfig } from './service.js';

// Inspect module-level bindings without importing task code or initializing a device.
const replayHooks = `
import ast, sys
try:
    module = ast.parse(sys.stdin.buffer.read(), filename="replay.py")
except SyntaxError as error:
    sys.exit(f"Invalid replay.py syntax on line {error.lineno}")
hooks = set()
for node in module.body:
    if isinstance(node, ast.FunctionDef):
        hooks.add(node.name)
    elif isinstance(node, ast.ImportFrom):
        hooks.update(alias.asname or alias.name for alias in node.names)
    elif isinstance(node, ast.Assign):
        names = {target.id for target in node.targets if isinstance(target, ast.Name)}
        if isinstance(node.value, ast.Lambda) or (isinstance(node.value, ast.Name) and node.value.id in hooks):
            hooks.update(names)
        else:
            hooks.difference_update(names)
print(*hooks, sep="\\n")
`;

async function prepareOperatorbenchConfig(
  context: DoctorContext,
): Promise<SdkEvaluatorConfig> {
  const config = object(context.binding.config.task, 'task');
  const task = await loadOperatorTask(
    string(config.directory, 'task.directory'),
    config.requireReplay === true,
  );
  const application = context.recipe.application;
  checkRecordedTask(config, !!task.replay, application.config.format);
  if (config.recordedRanking && application.pluginId === 'application.kernel') {
    const baseline = await readBaselineDirectory(
      { ...context, binding: application },
      kernelSourcePath(application.config.entryFile),
      context.signal,
    );
    if (Object.keys(await scanTree(baseline)).length !== 1)
      throw new Error(
        'Recorded ranking requires a single-file Ascend C baseline',
      );
  }
  const prepared = prepareEvaluationConfig(context.binding.config, {
    selected: task.cases[0]!,
    operation: 'evaluate',
    directory: context.directory,
    manifest: join(context.directory, 'manifest.json'),
  });
  if (config.recordedRanking && task.replay) {
    const benchmark = object(prepared.benchmark);
    const python = string(
      object(benchmark.config).python ?? 'python3',
      'benchmark.config.python',
    );
    const { stdout } = await runCommand(
      python,
      ['-I', '-S', '-c', replayHooks],
      {
        input: task.replay.toString('utf8'),
        signal: context.signal,
      },
    );
    const hooks = new Set(stdout.trim().split(/\r?\n/u));
    const required = ['prepare_calls', 'isolate_incumbent'];
    if (config.profileLayouts) required.push('layout_key');
    for (const name of required)
      if (!hooks.has(name))
        throw new Error(`Recorded ranking requires replay.py hook ${name}`);
  }
  return prepared;
}

export function createOperatorbenchDoctor(
  run?: SdkDoctorRunner,
): OperationDoctor {
  return (context) => sdkDoctorRules(context, prepareOperatorbenchConfig, run);
}

export const operatorbenchDoctor = createOperatorbenchDoctor();
