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

import { evolutionContext } from '../../src/plugins/shared/agent-editing/evolution-context.js';
import { parseLockedConfig } from '../../src/runtime/evolution/schema.js';
import { collectEvolutionEvidence } from '../../src/runtime/evolution/evidence.js';
import { readOfficeRun } from '../helpers/adaptive-office-evidence.js';
import { summarizeG3 } from '../helpers/adaptive-office-report.js';
import { digest } from '../../src/shared/json.js';
import { workerAttempt } from '../../src/runtime/manager/index.js';
import { WatchdogDispatch } from '../../src/runtime/watchdog/live.js';
import { saveIncident } from '../../src/runtime/watchdog/records.js';
import { readYaml } from '../../src/shared/yaml.js';
import { readdir } from 'node:fs/promises';
import { stringify } from 'yaml';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { object, string } from '../../src/shared/json.js';
import {
  agentContract,
  type OperationDefinition,
  type JsonObject,
} from '../../src/contracts/index.js';
import { proposerDefinition } from '../../src/plugins/proposer-agent/index.js';
import { reflectionDefinition } from '../../src/plugins/reflection-agent/index.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
import { processRuntime } from '../helpers/adaptive-trust.js';

const contract = {
  id: 'contract.failure-analysis',
  input_schema: { type: 'object', required: ['measurementRef', 'goal'] },
  output_schema: {
    type: 'object',
    required: ['goal'],
    properties: {
      goal: { type: 'string', minLength: 1, maxLength: 2000 },
      trainingAnalysis: { type: 'object' },
    },
  },
};
function steps(block: JsonObject): JsonObject[] {
  if (!Array.isArray(block.steps)) throw new Error('Missing steps');
  return block.steps.map((s) => object(s));
}
for (const improve of [true, false, null, 'repair'])
  test(
    (improve === null ? 'E01 ' : 'C08 ') +
      'WikiSkill runs a sealed analyzer before the current proposal and independently grades it ' +
      improve,
    async (t) => {
      const prompts: string[] = [];
      const delivered: JsonObject[] = [];
      let repair = false;
      const agent: OperationDefinition = {
        id: 'wiki.agent',
        contract: agentContract,
        configSchema: { type: 'object' },
        async create() {
          return {
            async execute(raw, ctx) {
              const request = object(raw);
              const cwd = join(string(request.cwd), 'candidate');
              const tool = async (name: string, input: JsonObject = {}) =>
                object(await ctx.callAgentTool(name, input));
              if (
                !JSON.stringify(request.tools ?? []).includes('plugin_scaffold')
              ) {
                prompts.push(string(request.message));
                const metadata = object(
                  JSON.parse(
                    await readFile(join(cwd, '../context/input.json'), 'utf8'),
                  ),
                );
                if (metadata.observations)
                  delivered.push(
                    object(object(metadata.observations).trainingAnalysis),
                  );
                await writeFile(
                  join(cwd, 'SKILL.md'),
                  '# Revised spreadsheet instructions',
                );
                return { text: 'Improved skill' };
              }
              const metadata = object(
                JSON.parse(
                  await readFile(join(cwd, '../context/input.json'), 'utf8'),
                ),
              );
              const effective = object(
                object(metadata.editConstraints).evolutionPermissions,
              );
              assert.equal(effective.policy, !repair);
              assert.equal(effective.state, improve === true);
              assert.equal(effective.officialEvaluation, 'immutable');
              const initial = object(effective.plugins);
              assert.equal(initial.canAddBinding, !repair);
              assert.deepEqual(
                initial,
                (await tool('plugin_inspect')).permissions,
              );
              assert.match(string(request.message), /evolutionPermissions/);
              if (!repair) {
                assert.deepEqual(initial.create, { allowNewContracts: true });
                assert.equal(initial.remainingSlots, improve === true ? 3 : 1);
                if (improve === true) {
                  const manifest = object(
                    JSON.parse(
                      await readFile(join(cwd, 'manifest.json'), 'utf8'),
                    ),
                  );
                  assert.deepEqual(Object.keys(manifest), [
                    'resources/proposer/prompt',
                  ]);
                  assert.ok(Array.isArray(effective.resources));
                  assert.deepEqual(
                    effective.resources.map((v) => object(v).path),
                    Object.keys(manifest),
                  );
                  const proposer = object(object(initial.bindings).proposer);
                  assert.deepEqual(proposer.modes, ['modify', 'replace']);
                  assert.deepEqual(object(initial.added).services, [
                    'readEvidence',
                  ]);
                  assert.ok(Array.isArray(initial.immutableBindings));
                  for (const key of ['agent', 'evaluator', 'selector'])
                    assert.ok(initial.immutableBindings.includes(key));
                }
                if (improve !== null)
                  assert.equal(
                    object(initial.added).evidence,
                    'training-summary',
                  );
                assert.deepEqual(
                  (await tool('policy_inspect')).evolutionPermissions,
                  effective,
                );
              }
              const inspect = async () => {
                const { draftId, snapshot } = await tool('plugin_inspect');
                return { draftId, snapshot };
              };
              const id = 'failure.analyzer';
              await tool('plugin_scaffold', {
                ...(await inspect()),
                id,
                ...(repair ? { source: true, binding: 'analyzer' } : {}),
                contract,
              });
              const dir = join(cwd, 'plugins', id);
              const index = join(dir, 'index.ts');
              if (improve !== null)
                await writeFile(
                  index,
                  (await readFile(index, 'utf8')).replace(
                    'services:[]',
                    "services:['readEvidence']",
                  ),
                );
              await writeFile(
                join(dir, 'service.ts'),
                improve === null
                  ? `import type {OperationDefinition} from 'arsi/contracts';
 export const create:OperationDefinition['create']=async()=>({async execute(){return {goal:'Improve reusable skills by local analysis'}},async dispose(){}});`
                  : `import type {OperationDefinition} from 'arsi/contracts';
 export const create:OperationDefinition['create']=async()=>({
 async execute(input,context){
 ${improve === 'repair' && !repair ? "if(process.pid>0)throw new Error('reproducible failure');" : ''}
 if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.measurementRef!=='string')throw new Error('missing evidence');
 if(!context.grantedServices?.includes('readEvidence')||context.grantedServices.includes('invokeAgent'))throw new Error('Incorrect service view');
 const evidence=await context.readEvidence([input.measurementRef]);
 const marker=JSON.stringify(evidence).match(/failure-([a-f0-9-]+)/)?.[1];
 if(!marker)throw new Error('missing training marker');
 return {goal:String(input.goal)+' Fix '+marker, trainingAnalysis: {
   sourceCallId: context.callId, evidenceRefs:[input.measurementRef], failureClusters:[marker]
 }};
 },async dispose(){}
 });`,
              );
              await tool('plugin_bind', {
                ...(await inspect()),
                plugin: id,
                binding: 'analyzer',
                config: {},
              });
              if (repair) return { text: 'Fixed defect' };
              const path = join(cwd, 'policy/flow.json');
              const flow = object(JSON.parse(await readFile(path, 'utf8')));
              const search = steps(flow).find((s) => s.id === 'search')!;
              const tasks = steps(search);
              const i = tasks.findIndex((s) => s.id === 'propose');
              const propose = object(tasks[i]!.with);
              tasks.splice(i, 0, {
                id: 'diagnose',
                type: 'invoke',
                use: 'analyzer',
                with: {
                  measurementRef: '${{ steps.train.output.measurementRef }}',
                  goal: propose.goal!,
                },
              });
              propose.goal = '${{ steps.diagnose.output.goal }}';
              if (improve !== null)
                propose.observations = {
                  trainingAnalysis:
                    '${{ steps.diagnose.output.trainingAnalysis }}',
                };
              search.steps = tasks;
              await writeFile(path, JSON.stringify(flow));
              const valid = await tool('policy_validate');
              assert.equal(valid.valid, true, JSON.stringify(valid));
              return { text: 'Use training feedback' };
            },
            async dispose() {},
          };
        },
      };
      const calls: string[][] = [];
      const f = await wikiFixture({
        edit: true,
        agent,
        reflection: reflectionDefinition,
        plugins: [
          proposerDefinition,
          judge(calls, improve ? [1, 0.5] : [1, 0]),
        ],
        marker: randomUUID(),
        patch: {
          ...(improve === 'repair'
            ? { watchdog: { mode: 'repair', agentRef: 'agent' } }
            : {}),
          reflection: { configFile: './reflection.yaml' },
          pluginRuntime: {
            ...processRuntime(),
            maxRepairAttempts: 1,
            ...(improve === true
              ? {
                  maxAddedBindings: 3,
                  bindings: {
                    proposer: {
                      services: [
                        'readEvidence',
                        'readCandidate',
                        'applicationMetadata',
                        'proposeCandidate',
                        'invokeAgent',
                      ],
                      invoke: ['agent'],
                      evidence: 'training-summary',
                    },
                  },
                }
              : {}),
            added:
              improve === null
                ? { services: [], invoke: [] }
                : {
                    services: ['readEvidence'],
                    invoke: [],
                    evidence: 'training-summary',
                  },
          },
          evolutionScope: {
            plugins: {
              create: { allowNewContracts: true },
              ...(improve === true
                ? {
                    bindings: { proposer: ['modify', 'replace'] },
                    immutable: { bindings: ['agent', 'evaluator', 'selector'] },
                  }
                : {}),
            },
          },
          evaluationProtocol: protocol(),
        },
      });
      t.after(f.dispose);
      await writeFile(
        join(f.manager.rootDirectory, 'reflection.yaml'),
        JSON.stringify({
          implementation: { config: { agentRef: 'agent' } },
          trigger: { on: 'before-step', step: 'propose', every: 1 },
          targets: {
            policy: true,
            ...(improve === true
              ? { state: true, include: { proposer: ['prompt'] } }
              : {}),
            plugins: {
              create: true,
              ...(improve === true
                ? { bindings: { proposer: ['modify', 'replace'] } }
                : {}),
            },
          },
        }),
      );
      const supervised = async (resume: boolean) => {
        const recipe = join(f.manager.rootDirectory, 'recipe.yaml');
        return f.manager.run(recipe, {
          id: 'repair-attempt',
          resume,
          [workerAttempt]: {
            dispatch: new WatchdogDispatch(async () => {}),
            prepare: () => readYaml(recipe),
            business() {},
            terminal() {},
          },
        });
      };
      if (improve === 'repair') {
        await assert.rejects(supervised(false), /reproducible failure/);
        const failed = (await f.manager.facts.list('calls')).find(
          (c) => c.bindingId === 'analyzer',
        )!;
        assert.equal(failed.status, 'failed');
        repair = true;
        await saveIncident(f.manager.facts, 'repair-attempt', {
          id: 'fault',
          decision: 'request-repair',
          outcome: 'resuming',
          repairCallId: failed.callId!,
        });
      }
      const result =
        improve === 'repair' ? await supervised(true) : await f.run();
      const runs = await f.manager.facts.list('evolution-runs');
      assert.equal(
        runs[0]?.status,
        'activated',
        JSON.stringify(runs.map((r) => r.reason)),
      );
      assert.equal(prompts.length, 1);
      assert.ok(
        prompts[0]!.includes(improve === null ? 'by local analysis' : f.marker),
        prompts[0],
      );
      assert.match(prompts[0]!, /Improve reusable skills/);
      const records = await f.manager.facts.list('calls');
      const [train, analyze, proposal] = [
        'evaluator',
        'analyzer',
        'proposer',
      ].map((key) => records.find((c) => c.bindingId === key)!);
      const load = await f.manager.facts.read(
        'plugin-loads',
        string(analyze.pluginId),
      );
      if (repair) {
        assert.ok(analyze.repairId);
        assert.ok(analyze.attemptId);
        assert.equal((await f.manager.facts.list('plugin-repairs')).length, 1);
      }
      assert.equal(load.pid, process.pid);
      assert.equal(load.backend, 'in-process');
      assert.equal(analyze.pluginArtifactDigest, load.digest);
      const revision = await f.manager.facts.read(
        'revisions',
        string(analyze.policyRevisionRef),
      );
      assert.equal(
        object(object(object(revision.transition).plugins).analyzer).digest,
        load.digest,
      );
      assert.equal(f.validations, 1);
      assert.equal(
        object(analyze.input).measurementRef,
        object(train.output).measurementRef,
      );
      assert.equal(object(proposal.input).goal, object(analyze.output).goal);
      assert.deepEqual(
        delivered,
        improve === null
          ? []
          : [
              {
                sourceCallId: analyze.callId,
                evidenceRefs: [object(train.output).measurementRef],
                failureClusters: [f.marker],
              },
            ],
      );
      assert.equal(analyze.policyRevisionRef, proposal.policyRevisionRef);
      if (improve === true || repair) {
        const official = records.filter((c) => c.bindingId === '_official');
        assert.equal(official.length, 3);
        const snapshot = await f.manager.withSavedExperiment(
          repair ? 'repair-attempt' : 'test',
          undefined,
          async ({ context, recipe, definition }) => {
            const collected = await collectEvolutionEvidence({
              context,
              kind: 'reflection',
              identity: 'after-analysis',
              capturedAt: new Date().toISOString(),
              window: 'cumulative',
              observe: {
                ...parseLockedConfig('reflection', definition.reflection!)
                  .observe,
                includeCandidateDiffs: false,
              },
              dataset: recipe.evidenceDataset,
            });
            const ref = string(collected.ref);
            const { query } = await evolutionContext(
              'reflection',
              [ref],
              context,
            );
            assert.ok(query);
            for (const hidden of official) {
              const measurementRef = string(
                object(hidden.output).measurementRef,
              );
              await assert.rejects(
                query.execute({ measurementRef, itemId: 't1' }, context.signal),
                /outside this Reflection evidence snapshot/,
              );
            }
            return context.facts.read('evidence-views', ref);
          },
        );
        const rows = object(snapshot.index).calls;
        assert.ok(Array.isArray(rows));
        const observations = rows.map((row) => object(row));
        const source = observations.find((c) => c.bindingId === 'analyzer');
        const consumer = observations.find((c) => c.bindingId === 'proposer');
        assert.ok(source && consumer, JSON.stringify(observations));
        assert.deepEqual(source.trainingReads, [
          object(train.output).measurementRef,
        ]);
        assert.equal(consumer.analysisSource, source.callId);
        assert.deepEqual(source.deliveredTo, [consumer.callId]);
        const exposed = JSON.stringify(snapshot.files);
        for (const hidden of official) {
          assert.ok(!exposed.includes(string(hidden.callId)));
          assert.ok(
            !exposed.includes(string(object(hidden.output).measurementRef)),
          );
        }
        assert.doesNotMatch(exposed, /"(?:v1|v2|h1)"/);
      }
      assert.notEqual(train.policyRevisionRef, analyze.policyRevisionRef);
      assert.deepEqual(f.calls, ['t1']);
      assert.deepEqual(calls, [['v1', 'v2'], ['v1', 'v2'], ['h1']]);
      assert.equal(object(result.official).adoptionCount, improve ? 1 : 0);
      if (improve === true) {
        const p = protocol();
        const expected = {
          digest: digest(p),
          metric: 'meanReward',
          ...p.splits,
        };
        const summary = summarizeG3(expected, [
          await readOfficeRun(
            f.manager.directory,
            'test',
            'directed',
            expected,
          ),
        ]);
        assert.equal(
          summary.runs[0]?.directedAcceptance,
          true,
          JSON.stringify(summary.runs[0]).slice(0, 1000),
        );
        assert.equal(summary.runs[0]?.validation?.meanReward, 0.75);
        assert.equal(summary.runs[0]?.usage.evaluationTasks, 6);
      }
      if (improve === null || improve === true) {
        const root = f.manager.rootDirectory;
        const ref = string(analyze.policyRevisionRef);
        const evidence = await f.manager.observations.adaptive('test');
        assert.equal(
          object(evidence.official).score,
          object(result.official).score,
        );
        assert.equal(
          (await f.manager.observations.overview('test')).official
            ?.adoptionCount,
          improve ? 1 : 0,
        );
        const active =
          Array.isArray(evidence.revisions) &&
          evidence.revisions
            .map((v) => object(v))
            .find((row) => row.id === ref);
        assert.ok(
          active && Array.isArray(active.plugins),
          JSON.stringify(evidence).slice(-1400),
        );
        assert.equal(
          object(active.plugins[0]).observedUse,
          'confirmed',
          JSON.stringify(active.plugins),
        );
        const strategy = join(root, 'portable');
        await f.manager.exportStrategy(ref, strategy);
        await f.manager.exportPlugin(ref, 'analyzer', join(root, 'alone'));
        const entries = await readdir(join(strategy, 'plugins'));
        assert.equal(entries.length, 1);
        assert.equal(
          await readFile(
            join(strategy, 'plugins', entries[0]!, 'plugin.json'),
            'utf8',
          ),
          await readFile(join(root, 'alone/plugin.json'), 'utf8'),
        );
        const original = await readYaml(join(root, 'recipe.yaml'));
        for (const [id, selection] of [
          ['fresh', { package: './portable' }],
          ['direct', { revision: ref }],
        ] as const) {
          const file = join(root, id + '.yaml');
          await writeFile(
            file,
            stringify({
              ...original,
              reflection: false,
              policy: { ...object(original.policy), ...selection },
            }),
          );
          const imported = await f.manager.run(file, { id });
          assert.equal(imported.status, 'succeeded');
          const call = (await f.manager.facts.list('calls')).find(
            (c) => c.experimentId === id && c.bindingId === 'analyzer',
          );
          assert.equal(object(call?.output).goal, object(analyze.output).goal);
          assert.notEqual(call?.callId, analyze.callId);
          if (improve === true) {
            const fresh: JsonObject = delivered.at(-1)!;
            assert.equal(fresh.sourceCallId, call?.callId);
            assert.deepEqual(fresh.evidenceRefs, [
              object(call?.input).measurementRef,
            ]);
            assert.notDeepEqual(fresh.evidenceRefs, delivered[0]!.evidenceRefs);
          }
        }
      }
    },
  );
