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

import { execFileSync } from 'node:child_process';

/** Exercise the installed SDKs together without a model, Docker, or a Harness. */
export function checkSdkConsumer(
  packageDirectory,
  resourceDirectory,
  isolated = false,
) {
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
import assert from 'node:assert/strict';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

import {Evaluator,inspectHarnessResources} from 'arsi-evaluator';
import {RuntimeContext} from './dist/src/contracts/index.js';
import {FileArtifacts} from './dist/src/runtime/storage/index.js';
import {createAgentbench} from './dist/src/plugins/evaluator-agentbench/service.js';
if(${JSON.stringify(isolated)}){
 const installed=await realpath(${JSON.stringify(packageDirectory)});
 for(const name of ['arsi-evaluator']){
  const entry=await realpath(fileURLToPath(import.meta.resolve(name)));
  assert.ok(entry.startsWith(installed+sep),name+' must be bundled inside the installed RSI package');
 }
}
const resources=${JSON.stringify(resourceDirectory)};
const verified=await inspectHarnessResources(resources,'dsh');
assert.equal(verified.harness.name,'dsh');
const root=await mkdtemp(join(tmpdir(),'rsi-sdk-consumer-'));
process.env.EVALUATOR_RUN_INDEX_DIR=join(root,'run-index');
try {
 const evaluator = new Evaluator();
 process.env.EVALUATOR_NETWORK_CONFIG=join(root,'network.yaml');
 await writeFile(process.env.EVALUATOR_NETWORK_CONFIG,'{}\\n');
 const invalidDoctorConfig=join(root,'invalid-doctor.json');
 await writeFile(invalidDoctorConfig,'{}');
 await assert.rejects(evaluator.doctor({configPath:invalidDoctorConfig,
  networkConfigPath:process.env.EVALUATOR_NETWORK_CONFIG,
  env:process.env,signal:new AbortController().signal}),/benchmark|services/i);
 await assert.rejects(evaluator.cleanup({configPath:invalidDoctorConfig}),/benchmark|services/i);
 const plugin=\`
import {appendFileSync} from 'node:fs';
import {inspectHarnessResources,solverContract} from \${JSON.stringify(import.meta.resolve('arsi-evaluator'))};
export const inject=['evaluator'];
export function apply(ctx){
 ctx.effect(()=>()=>appendFileSync(new URL('./disposed',import.meta.url),'done,'));
 ctx.evaluator.registerProfile({role:'benchmark',id:'resource-smoke',protocol:'harness'});
 ctx.evaluator.register('benchmark','resource-smoke',value=>value,config=>({
  async resolveSource(){return {source:'resource-smoke',revision:'1',files:[],metadata:{}};},
  async *enumerate(){yield {id:'resources',recordKey:0};},
  async prepare(){return {id:'resources',input:{id:'resources',prompt:'Verify the resources'},verification:null,
   solveEnv:{workdir:'.',image:null,initialFiles:[],runtime:[]},verifyEnv:null,transfer:null};},
  async verify(_task,result){const passed=result.finalText===config.digest;return {score:Number(passed),passed,details:{}};}
 }));
 ctx.evaluator.registerComponent(solverContract,'resource-smoke',value=>value,config=>({
  requirements(){return [];},
  async solve(){
   appendFileSync(new URL('./executions',import.meta.url),'run,');
   const result=await inspectHarnessResources(config.path,'dsh');
   return {finalText:result.digest,usage:{inputTokens:null,outputTokens:null,totalTokens:null}};
  }
 }));
}
\`;
 await writeFile(join(root,'plugin.mjs'),plugin);
 const patchPath=join(root,'patch.yaml'),configPath=join(root,'config.yaml');
 await writeFile(patchPath,JSON.stringify([{insert:[{id:'resource-smoke',name:'./plugin.mjs'}]}]));
 await writeFile(configPath,JSON.stringify({
  services:{default:{model:'fixture',base_url:'https://fixture.invalid',api_key:'$'+'{RSI_SDK_TEST_KEY}'}},
  benchmark:{name:'resource-smoke',config:{digest:verified.digest}},evaluation:{solver:{name:'resource-smoke',config:{path:resources}}},
  environment:'local',run:{onError:'abort',timeoutSeconds:30},output:{directory:join(root,'results')}
 }));
 const options={configPath,patchPath,env:{...process.env,RSI_SDK_TEST_KEY:'fixture-only'}};
 const result=await evaluator.run(options);
 assert.equal(result.kind,'local');assert.equal(result.exitCode,0,JSON.stringify(result.snapshot.records));
 assert.equal(result.snapshot.run.status,'completed');
 assert.equal(result.snapshot.records.length,1);
 assert.equal(result.snapshot.records[0].result.payload.verdict.passed,true);
 assert.equal(result.snapshot.records[0].cleanupStatus,'cleaned');
 assert.ok((await readFile(result.reportPath,'utf8')).length);
 const resumed=await evaluator.run({...options,resume:true});
 assert.equal(resumed.runId,result.runId);assert.equal(resumed.exitCode,0);
 assert.equal(await readFile(join(root,'executions'),'utf8'),'run,');
 assert.equal(await readFile(join(root,'disposed'),'utf8'),'done,done,');
 assert.equal(await evaluator.report(result.runDirectory),result.reportPath);
 const artifacts=new FileArtifacts(join(root,'rsi-artifacts'));
 let measurement,charges=0;
 const context=new RuntimeContext().extend({
  directory:join(root,'adapter'),experimentId:'smoke',callId:'smoke',
  signal:new AbortController().signal,artifacts,
  async charge(metric,amount){assert.equal(metric,'evaluationRuns');charges+=amount;},
  async withInstance(candidate,capability,use){
   assert.equal(candidate,'candidate-smoke');assert.equal(capability,'harness');
   return use({directory:resources,resourceDigest:verified.digest});
  },
  async recordMeasurement(value){measurement=value;return value.ref;}
 });
 const config=JSON.parse(await readFile(configPath,'utf8'));delete config.output;
 config.evaluation.solver={name:'dsh',config:{}};
 const adapter=await createAgentbench(config,context,async options=>{
  const native=JSON.parse(await readFile(options.configPath,'utf8'));
  assert.equal(native.evaluation.solver.name,'dsh');
  assert.equal(native.evaluation.solver.config.resources.path,resources);
  assert.deepEqual(native.run.unitIds,['resources']);
  return result;
 });
 try{
  const output=await adapter.execute({candidateRef:'candidate-smoke',taskIds:['resources']},context);
  assert.equal(output.measurementRef,'measurement-smoke');assert.equal(charges,1);
  assert.equal(measurement.status,'succeeded');assert.equal(measurement.coverage,'complete');
  assert.deepEqual(measurement.metrics.successRate.value,{kind:'scalar',value:1});
  const items=await artifacts.readJson(measurement.itemsRef);
  assert.equal(items.items[0].subject.id,'resources');
  const evidence=await artifacts.readJson(measurement.evidenceIndexRef);
  assert.ok(evidence.entries.some(entry=>entry.kind==='native-result'));
 }finally{await adapter.dispose();}
 console.log('RSI adapter + Evaluator + DSH resources: measurement, evidence, report, cleanup and resume passed.');
}finally{await rm(root,{recursive:true,force:true});}
`,
    ],
    { cwd: packageDirectory, stdio: 'inherit', timeout: 60000 },
  );
}
