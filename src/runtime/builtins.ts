// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { fileURLToPath } from 'node:url';
import { Registry } from './registry/index.js';
import { Policy } from './policy/index.js';
import { harnessDefinition } from '../plugins/application-harness/index.js';
import { inferenceDefinition } from '../plugins/application-inference/index.js';
import { piDefinition } from '../plugins/agent-pi/index.js';
import { claudeCodeDefinition } from '../plugins/agent-claudecode/index.js';
import { openCodeDefinition } from '../plugins/agent-opencode/index.js';
import { dshDefinition } from '../plugins/agent-dsh/index.js';
import { codexDefinition } from '../plugins/agent-codex/index.js';
import { traeDefinition } from '../plugins/agent-trae/index.js';
import { proposerDefinition } from '../plugins/proposer-agent/index.js';
import { operatorProposerDefinition } from '../plugins/proposer-operator/index.js';
import { operatorSummaryEvidence } from '../plugins/summarizer-operator/evidence.js';
import { operatorSummarizerDefinition } from '../plugins/summarizer-operator/index.js';
import { harnessVerifierDefinition } from '../plugins/verifier-harness/index.js';
import { gridProposerDefinition } from '../plugins/proposer-grid/index.js';
import { optunaProposerDefinition } from '../plugins/proposer-optuna/index.js';
import { paretoEvolutionProposerDefinition } from '../plugins/proposer-pareto-evolution/index.js';
import { memoryStageContract } from '../contracts/plugin-types/memory.js';
import { memoryDefinition } from '../plugins/memory-agent/index.js';
import { reflectionDefinition } from '../plugins/reflection-agent/index.js';
import { agentbenchDefinition } from '../plugins/evaluator-agentbench/index.js';
import { gymDefinition } from '../plugins/evaluator-gym/index.js';
import { inferencebenchDefinition } from '../plugins/evaluator-inferencebench/index.js';
import { inferenceSelectorDefinition } from '../plugins/selector-inference/index.js';
import { metricAnalyzerDefinition } from '../plugins/analyzer-metrics/index.js';
import { metricSelectorDefinition } from '../plugins/selector-metrics/index.js';
import { artifactSelectorDefinition } from '../plugins/selector-artifacts/index.js';
import { kernelApplicationDefinition } from '../plugins/application-kernel/index.js';
import { operatorbenchDefinition } from '../plugins/evaluator-operatorbench/index.js';
import type { OperationDefinition } from '../contracts/index.js';
import type { SummaryEvidence } from '../contracts/models/summary-evidence.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    rsiSummaryEvidence: SummaryEvidence;
  }
}

/** Only supervised workers install the internal diagnosis service. */
export async function registerWorkerWatchdog(
  registry: Registry,
): Promise<void> {
  const { watchdogPlugin } = await import('../plugins/watchdog-agent/index.js');
  registry.context.plugin(watchdogPlugin);
}

/** Startup code is the sole built-in registration list. Registration never runs an experiment. */
export async function registerBuiltins(registry: Registry): Promise<void> {
  registry.context.provide('rsiSummaryEvidence', operatorSummaryEvidence);
  registry.registerOperation(harnessDefinition);
  registry.registerOperation(inferenceDefinition);
  registry.registerOperation(kernelApplicationDefinition);
  for (const [, definition] of builtinSourceDefinitions())
    registry.registerOperation(definition);
  registry.registerOperation(reflectionDefinition);
  registry.registerContract(memoryStageContract);
  for (const path of [
    'memory/dreaming.yaml',
    'harness2/policy.yaml',
    'greedy/policy.yaml',
    'wikiskill/policy.yaml',
    'gym-rsi/policy.yaml',
    'operator-search/policy.yaml',
    'parameter/grid/policy.yaml',
    'parameter/optuna/policy.yaml',
    'parameter/agent/policy.yaml',
    'gepa/policy.yaml',
  ]) {
    const file = fileURLToPath(new URL(`../policies/${path}`, import.meta.url));
    const policy = await Policy.load(file, registry);
    registry.registerPolicy(String(policy.id), file);
  }
}

export function builtinSourceDefinitions(): [string, OperationDefinition][] {
  return [
    ['agent-pi', piDefinition],
    ['agent-claudecode', claudeCodeDefinition],
    ['agent-opencode', openCodeDefinition],
    ['agent-dsh', dshDefinition],
    ['agent-codex', codexDefinition],
    ['agent-trae', traeDefinition],
    ['proposer-agent', proposerDefinition],
    ['proposer-operator', operatorProposerDefinition],
    ['summarizer-operator', operatorSummarizerDefinition],
    ['verifier-harness', harnessVerifierDefinition],
    ['proposer-grid', gridProposerDefinition],
    ['proposer-optuna', optunaProposerDefinition],
    ['proposer-pareto-evolution', paretoEvolutionProposerDefinition],
    ['memory-agent', memoryDefinition],
    ['evaluator-agentbench', agentbenchDefinition],
    ['evaluator-gym', gymDefinition],
    ['evaluator-inferencebench', inferencebenchDefinition],
    ['analyzer-metrics', metricAnalyzerDefinition],
    ['selector-inference', inferenceSelectorDefinition],
    ['selector-metrics', metricSelectorDefinition],
    ['selector-artifacts', artifactSelectorDefinition],
    ['evaluator-operatorbench', operatorbenchDefinition],
  ];
}

export { lockCodexHome } from '../plugins/agent-codex/home.js';

// Offline application operations do not require an experiment or a running evaluator.
export * as nativeDelivery from '../plugins/application-harness/native/index.js';
export {
  bindHarnessInputs,
  planHarnessTarget,
} from '../plugins/application-harness/target.js';
export { validateHarnessInputs } from '../plugins/application-harness/project.js';
export { exportCandidate } from '../plugins/application-harness/export.js';
export {
  installCandidate,
  rollbackCandidate,
  type Destination,
  type DeliveryOptions,
} from '../plugins/application-harness/install.js';
export { mergeBaseline } from '../plugins/application-harness/merge.js';
