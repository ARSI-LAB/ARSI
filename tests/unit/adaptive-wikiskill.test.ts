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
    properties: { goal: { type: 'string', minLength: 1, maxLength: 2000 } },
  },
};
function steps(block: JsonObject): JsonObject[] {
  if (!Array.isArray(block.steps)) throw new Error('Missing steps');
  return block.steps.map((s) => object(s));
}
for (const improve of [true, false, null])
  test(
    (improve === null ? 'E01 ' : 'C08 ') +
      'WikiSkill runs a sealed analyzer before the current proposal and independently grades it ' +
      improve,
    async (t) => {
      const prompts: string[] = [];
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
                await writeFile(
                  join(cwd, 'SKILL.md'),
                  '# Revised spreadsheet instructions',
                );
                return { text: 'Improved skill' };
              }
              const inspect = async () => {
                const { draftId, snapshot } = await tool('plugin_inspect');
                return { draftId, snapshot };
              };
              const id = 'failure.analyzer';
              await tool('plugin_scaffold', {
                ...(await inspect()),
                id,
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
 if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.measurementRef!=='string')throw new Error('missing evidence');
 const evidence=await context.readEvidence([input.measurementRef]);
 const marker=JSON.stringify(evidence).match(/failure-([a-f0-9-]+)/)?.[1];
 if(!marker)throw new Error('missing training marker');
 return {goal:String(input.goal)+' Fix '+marker};
 },async dispose(){}
 });`,
              );
              await tool('plugin_bind', {
                ...(await inspect()),
                plugin: id,
                binding: 'analyzer',
                config: {},
              });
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
          reflection: { configFile: './reflection.yaml' },
          pluginRuntime: {
            ...processRuntime(),
            added:
              improve === null
                ? { services: [], invoke: [] }
                : {
                    services: ['readEvidence'],
                    invoke: [],
                    evidence: 'training-summary',
                  },
          },
          evolutionScope: { plugins: { create: { allowNewContracts: true } } },
          evaluationProtocol: protocol(),
        },
      });
      t.after(f.dispose);
      await writeFile(
        join(f.manager.rootDirectory, 'reflection.yaml'),
        JSON.stringify({
          implementation: { config: { agentRef: 'agent' } },
          trigger: { on: 'before-step', step: 'propose', every: 1 },
          targets: { policy: true, plugins: { create: true } },
        }),
      );
      const result = await f.run();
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
      assert.notEqual(load.pid, process.pid);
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
      assert.equal(analyze.policyRevisionRef, proposal.policyRevisionRef);
      assert.notEqual(train.policyRevisionRef, analyze.policyRevisionRef);
      assert.deepEqual(f.calls, ['t1']);
      assert.deepEqual(calls, [['v1', 'v2'], ['v1', 'v2'], ['h1']]);
      assert.equal(object(result.official).adoptionCount, improve ? 1 : 0);
    },
  );
