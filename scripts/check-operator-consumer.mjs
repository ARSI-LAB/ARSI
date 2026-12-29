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

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareNodeFixture } from '../tests/fixtures/operator-sdk/executable.ts';

/** Exercise the packaged search loop with explicitly supplied retrieval resources. */
export async function checkOperatorConsumer(consumer, example) {
  const sdkWorker = join(example, 'sdk-fixture-worker.mjs');
  await copyFile(
    new URL('../tests/fixtures/operator-sdk/worker.mjs', import.meta.url),
    sdkWorker,
  );
  const sdkExecutable = await prepareNodeFixture(sdkWorker);
  const file = join(consumer, 'operator-search-consumer.mjs');
  await writeFile(
    file,
    `
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createRuntime, agentContract } from 'arsi';
const require=createRequire(import.meta.resolve('arsi'));
const {parse,stringify}=require('yaml');
const example=${JSON.stringify(example)};
process.env.EVALUATOR_NETWORK_CONFIG=join(example,'network.yaml');
await writeFile(process.env.EVALUATOR_NETWORK_CONFIG,'{}\\n');
const source=marker=>'# '+marker+'\\ndef kernel_function(x):\\n    for i in range(2):\\n        y = x + 1\\n    return y\\n';
await writeFile(join(example,'baseline/input.py'),source('fixture:latency=10'));
const modelDirectory=join(example,'model');await mkdir(modelDirectory);
const bytes=Buffer.from('{}\\n');await writeFile(join(modelDirectory,'config.json'),bytes);
const identityFile=join(example,'embedding-identity.json');
await writeFile(identityFile,JSON.stringify({schemaVersion:'rsi.operator-embedding-identity/v1',model:{id:'test-model',revision:'test-revision'},encoding:{queryPromptName:'query',normalizeEmbeddings:true,device:'cpu',batchSize:32},files:[{path:'config.json',sha256:createHash('sha256').update(bytes).digest('hex')}]}));
const embeddingPython=join(example,'embedding-worker.mjs');
await writeFile(embeddingPython,'#!'+process.execPath+'\\n'+\`import {readFile,writeFile} from 'node:fs/promises';
const arg=name=>process.argv[process.argv.indexOf(name)+1];
const request=JSON.parse(await readFile(arg('--request'),'utf8'));const identity=JSON.parse(await readFile(request.identityFile,'utf8'));
await writeFile(arg('--response'),JSON.stringify({schemaVersion:'rsi.operator-retrieval/v1',embeddingDigest:request.embeddingDigest,resourcesDigest:request.resourcesDigest,matches:[],knowledgeContext:'',omitted:{techniques:[],examples:[]},model:identity.model,runtime:{python:'TEST-FIXTURE',sentenceTransformers:'TEST-FIXTURE',transformers:'TEST-FIXTURE',torch:'TEST-FIXTURE'}}));\`);
await chmod(embeddingPython,0o755);
const resourcesDirectory=join(example,'external-knowledge');await mkdir(join(resourcesDirectory,'knowledge'),{recursive:true});
await writeFile(join(resourcesDirectory,'knowledge/manifest.json'),JSON.stringify({schemaVersion:'rsi.operator-knowledge/v1',techniques:[],metrics:[],resources:[]}));
const recipe=parse(await readFile(join(example,'recipe.search.yaml'),'utf8'));
recipe.watchdog=false;
recipe.memory=false;
recipe.reflection=false;
const examplePromptsDirectory=recipe.bindings.proposer.config.promptsDirectory;
assert.equal(typeof examplePromptsDirectory,'string','the example explicitly selects its local prompts');
const exampleSummaryBinding=recipe.bindings.summarizer;
delete recipe.bindings.summarizer;
const evaluator=recipe.bindings.evaluator.config;
evaluator.benchmark.config.python=${JSON.stringify(sdkExecutable)};
evaluator.benchmark.config.timeoutSeconds=15;
evaluator.run.timeoutSeconds=45;
recipe.policy={id:'policy.operator-search',config:{goal:'Installed functional fixture',caseIds:['fixed'],maxAttempts:1,repairLimit:0,metricsEnabled:false}};
recipe.bindings.agent={plugin:'agent.installed-operator-fixture',config:{}};
recipe.bindings.proposer={plugin:'proposer.operator',config:{agentRef:'agent',task:{directory:join(example,'task')},embedding:{python:embeddingPython,modelDirectory,identityFile,resourcesDirectory,retrievalScript:embeddingPython}}};
recipe.budget={operations:256,evaluationRuns:14,elapsedWallMs:2400000,cleanupReserveMs:60000};
const path=join(example,'recipe.search.fixture.yaml');await writeFile(path,stringify(recipe));
const runtime=await createRuntime({rootDirectory:join(example,'search-workspace')});const stages=[];
const promptStages=['diagnose','generate','summarize'];
const readPrompts=async directory=>Object.fromEntries(await Promise.all(promptStages.map(async stage=>[stage,await readFile(join(directory,stage+'.md'),'utf8')])));
let expectedPrompts;
runtime.registry.registerOperation({id:'agent.installed-operator-fixture',contract:agentContract,configSchema:{type:'object'},async create(){return{async execute(request,context){const input=JSON.parse(await readFile(join(request.cwd,'context/input.json'),'utf8'));const stage=input.stage;stages.push(stage);
const instructions=await readFile(join(request.cwd,'AGENTS.md'),'utf8');
assert.ok(instructions.startsWith(expectedPrompts[stage].trimEnd()),'the selected prompt reaches the Agent');
assert.match(await readFile(join(request.cwd,'context/sources',input.sourcePath),'utf8'),/def kernel_function/);
if(stage!=='summarize')assert.ok(await readFile(join(request.cwd,'context/task/task.json'),'utf8'));
assert.ok(await readFile(join(request.cwd,'roles/operator-reviewer.md'),'utf8'));
if(stage==='diagnose'){await context.callAgentTool('submit_diagnosis',{issues:[{issue_type:'loop_invariant_hoisting',issue_summary:'Invariant expression inside loop',problematic_code:['        y = x + 1'],evidence:['x does not change in the loop']}]});return{text:'Found one source-backed opportunity'};}
if(stage==='summarize')return{text:'Synthetic measured result'};
assert.deepEqual(request.capture,['candidate']);assert.equal(request.tools,undefined);
await writeFile(join(request.cwd,'candidate',input.sourcePath),source('fixture:latency=8'));return{text:'Installed fixture change'};
},async dispose(){}};}});
try{
expectedPrompts=await readPrompts(join(dirname(runtime.registry.policy('policy.operator-search')),'prompts-triton'));
const examplePrompts=await readPrompts(resolve(example,examplePromptsDirectory));
assert.notEqual(expectedPrompts.generate,examplePrompts.generate,'the packaged default and Triton example supply distinct generation guidance');
const result=await runtime.manager.run(path,{id:'installed-triton-defaults'});
assert.equal(result.status,'succeeded');assert.equal(result.output.stopReason,'accepted');assert.equal(result.output.finalValidity,'valid');assert.equal(result.output.delivery.accepted,true);
assert.equal(result.usage.evaluationRuns,4);assert.deepEqual(stages,['diagnose','generate','summarize']);
const calls=await runtime.manager.facts.list('calls');await runtime.manager.run(path,{id:result.id,resume:true});assert.deepEqual(await runtime.manager.facts.list('calls'),calls);
assert.ok((await runtime.manager.facts.list('instances')).every(i=>i.status==='released'));
const taskFile=join(example,'task/task.json');
const task=JSON.parse(await readFile(taskFile,'utf8'));
await writeFile(taskFile,JSON.stringify({...task,replay:'replay.py'}));
await writeFile(join(example,'task/replay.py'),'# Synthetic worker replay fixture\\n');
recipe.application.config.format='ascendc';
expectedPrompts=await readPrompts(join(dirname(runtime.registry.policy('policy.operator-search')),'prompts-ascendc'));
await writeFile(path,stringify(recipe));stages.length=0;
const ascendc=await runtime.manager.run(path,{id:'installed-ascendc-defaults'});
assert.equal(ascendc.status,'succeeded');assert.equal(ascendc.output.delivery.accepted,true);assert.deepEqual(stages,promptStages);
recipe.bindings.proposer.config.promptsDirectory=examplePromptsDirectory;
recipe.bindings.summarizer=exampleSummaryBinding;
await writeFile(path,stringify(recipe));expectedPrompts=examplePrompts;stages.length=0;
const configured=await runtime.manager.run(path,{id:'installed-prompt-overrides'});
assert.equal(configured.status,'succeeded');assert.equal(configured.output.finalValidity,'valid');
assert.equal(configured.usage.evaluationRuns,4);assert.deepEqual(stages,promptStages);
assert.ok((await runtime.manager.facts.list('instances')).every(i=>i.status==='released'));
console.log('Installed operator Proposer: Triton-Ascend and Ascend C packaged defaults and explicit example prompts reach the Agent; SDK search, final assessment, cleanup and completed resume passed.');
}finally{await runtime.dispose();}
`,
  );
  execFileSync(process.execPath, [file], {
    cwd: consumer,
    stdio: 'inherit',
    // One Windows process runs three SDK searches and reopens a completed
    // experiment. Allow a minute per search on Windows filesystems.
    timeout: process.platform === 'win32' ? 180000 : 60000,
  });
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [
        join(
          consumer,
          'node_modules/arsi/dist/src/entries/operator-search-usage.js',
        ),
        'installed-ascendc-defaults',
      ],
      {
        cwd: join(example, 'search-workspace'),
        encoding: 'utf8',
        timeout: 30000,
      },
    ),
  );
  assert.equal(report.id, 'installed-ascendc-defaults');
  assert.deepEqual(report.operatorSearchUsage.proposals, {
    calls: 1,
    candidatesCreated: 1,
  });
  assert.equal(report.operatorSearchUsage.agentCalls.diagnosis.calls, 1);
  console.log(
    'Installed operator usage script reported the selected experiment.',
  );
}
