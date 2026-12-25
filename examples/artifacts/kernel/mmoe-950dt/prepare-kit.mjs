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
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';

const [results, destination, skillsCheckout] = process.argv.slice(2);
if (process.argv.length !== 5) {
  throw new Error(
    'Usage: node prepare-kit.mjs PREVIOUS_RESULTS NEW_KIT CANNBOT_SKILLS_CHECKOUT',
  );
}
const example = dirname(fileURLToPath(import.meta.url));
const repo = resolve(example, '../../../..');
const kit = resolve(destination);
const prCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: repo,
  encoding: 'utf8',
}).trim();
const skillsRevision =
  process.env.CANNBOT_SKILLS_REVISION ||
  '2818cd2159ca0c14d4f30f70a940047862771acb';
const skillsCommit = execFileSync(
  'git',
  ['rev-parse', '--verify', '--end-of-options', `${skillsRevision}^{commit}`],
  { cwd: skillsCheckout, encoding: 'utf8' },
).trim();
const skillsDirectory = join(kit, 'cannbot-skills');
const rounds = 10;
const policyId = 'policy.mmoe-fixed-rounds';
const plugin = join(kit, 'plugin');
const policyDirectory = join(plugin, 'policies/operator-search');
const readYaml = async (path) => parse(await readFile(path, 'utf8'));
const writeYaml = (path, value) =>
  writeFile(path, stringify(value, { lineWidth: 0 }));
const { logicalDevice, logicalDeviceName } = await readYaml(
  join(results, 'evidence/common/device-mapping.json'),
);
if (
  typeof logicalDeviceName !== 'string' ||
  logicalDeviceName.trim() === '' ||
  !Number.isSafeInteger(logicalDevice) ||
  logicalDevice < 0
) {
  throw new Error(
    'Expected a device name and logical index in evidence/common/device-mapping.json',
  );
}

async function exportTree(checkout, revision, paths, directory) {
  await mkdir(directory);
  const archive = join(kit, 'source.tar');
  execFileSync(
    'git',
    ['archive', '--format=tar', '--output', archive, revision, '--', ...paths],
    { cwd: checkout },
  );
  execFileSync('tar', ['-xf', archive, '-C', directory]);
  await rm(archive);
}

await mkdir(kit);
try {
  await exportTree(
    repo,
    prCommit + ':src',
    ['policies/operator-search', 'contracts/policies/candidate-input.yaml'],
    plugin,
  );
  await exportTree(skillsCheckout, skillsCommit, [], skillsDirectory);
  const skillFiles = execFileSync(
    'git',
    ['ls-tree', '-r', '--name-only', '-z', skillsCommit],
    { cwd: skillsCheckout, encoding: 'utf8' },
  )
    .split('\0')
    .filter((path) => /(^|\/)SKILL\.md$/.test(path));
  const skillIndex = [];
  for (const path of skillFiles) {
    const text = await readFile(join(skillsDirectory, path), 'utf8');
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    if (!frontmatter) throw new Error('Missing skill frontmatter: ' + path);
    const { name, description } = parse(frontmatter[1]);
    if (typeof name !== 'string' || typeof description !== 'string')
      throw new Error('Expected a skill name and description: ' + path);
    skillIndex.push({ path, name, description });
  }
  await writeFile(
    join(skillsDirectory, 'rsi-skill-index.json'),
    JSON.stringify(skillIndex, null, 2) + '\n',
    { flag: 'wx' },
  );
  await cp(join(example, 'cannbot-catalog'), join(kit, 'cannbot-catalog'), {
    recursive: true,
  });
  await writeFile(
    join(kit, 'hardware-context.md'),
    `The recorded device is ${logicalDeviceName} (npu:${logicalDevice}).\n` +
      'Use the recorded operator, source and measured profile to plan work distribution and UB usage.\n',
  );

  // Keep collecting metrics after a round with no change or no improvement.
  const policyPath = join(policyDirectory, 'policy.yaml');
  const policy = await readYaml(policyPath);
  const loop = policy.steps.find((step) => step.id === 'metrics_loop');
  for (const id of ['check_search_progress', 'check_plateau']) {
    const index = loop.steps.findIndex((step) => step.id === id);
    if (index < 0) throw new Error('Missing metrics loop step: ' + id);
    loop.steps.splice(index, 1);
  }
  const nearMiss = loop.steps.find((step) => step.id === 'profile_near_miss');
  const plateauGuard =
    'state.noImprovementCount + 1 < config.maxNoImprovement && ';
  if (!nearMiss.if.includes(plateauGuard))
    throw new Error('Unexpected near-miss profiling condition');
  nearMiss.if = nearMiss.if.replace(plateauGuard, '');
  policy.id = policyId;
  await writeYaml(policyPath, policy);

  const configPath = join(policyDirectory, 'schemas/config.yaml');
  const config = await readYaml(configPath);
  delete config.properties.maxNoImprovement;
  delete config.properties.maxConsecutiveNoChange;
  await writeYaml(configPath, config);
  const diagnosis = join(
    policyDirectory,
    'prompts-ascendc/diagnose-metrics.md',
  );
  await writeFile(
    diagnosis,
    (await readFile(diagnosis, 'utf8')).replace(
      'No new hypothesis stops this search with the incumbent retained.',
      'A round with no new hypothesis retains the incumbent for the next round.',
    ),
  );
  await writeFile(
    join(plugin, 'index.mjs'),
    [
      "import { fileURLToPath } from 'node:url';",
      'export function register(registry) {',
      `  registry.registerPolicy('${policyId}', fileURLToPath(new URL('./policies/operator-search/policy.yaml', import.meta.url)));`,
      '}',
      '',
    ].join('\n'),
  );

  for (const [arm, previous] of [
    ['embedding', 'embedding-concat'],
    ['relu', 'relu'],
  ]) {
    const recipe = await readYaml(
      join(results, 'evidence', previous, 'effective-recipe.yaml'),
    );
    const search = recipe.policy.config;
    if (
      recipe.policy.id !== 'policy.operator-search' ||
      !search.metricsEnabled ||
      recipe.application.config.format !== 'ascendc' ||
      !recipe.bindings.deliverySelector
    ) {
      throw new Error(
        'Expected the standalone RSI AscendC recipe for ' + previous,
      );
    }
    if (
      recipe.bindings.evaluator.config.benchmark.config.device !== logicalDevice
    )
      throw new Error(
        'Evaluator device differs from the recorded device for ' + previous,
      );
    delete recipe.budget;
    delete recipe.bindings.deliveryBudget;
    delete recipe.bindings.agent.config.timeoutMs;
    recipe.policy = {
      id: policyId,
      config: {
        goal:
          search.goal +
          ' Use the cannbot-catalog skill to find relevant CANNBot guidance for the target device, the recorded operator and measured bottlenecks. Read the applicable skill and references before applying them. In the rationale, cite the repository path and connect it to the source or measured profile. Use knowledge-query for chip-specific API questions.',
        caseIds: search.caseIds,
        maxAttempts: search.maxAttempts,
        repairLimit: search.repairLimit,
        metricsEnabled: true,
        maxRounds: rounds,
      },
    };
    const proposer = recipe.bindings.proposer.config;
    proposer.hardwareContextFile = './hardware-context.md';
    proposer.skills = ['./cannbot-catalog'];
    // Let the Policy select the prompts from the same revision as its flow.
    delete proposer.promptsDirectory;
    delete recipe.bindings.summarizer.config.promptFile;
    await writeYaml(join(kit, arm + '.recipe.yaml'), recipe);
  }
  await writeFile(join(kit, 'arsi-commit.txt'), prCommit + '\n');
  await writeFile(join(kit, 'cannbot-skills-commit.txt'), skillsCommit + '\n');
  for (const file of [
    'rerun.sh',
    'runtime.example.sh',
    'README.md',
    'README.zh-CN.md',
  ]) {
    await copyFile(join(example, file), join(kit, file));
  }
} catch (error) {
  await rm(kit, { recursive: true, force: true });
  throw error;
}
