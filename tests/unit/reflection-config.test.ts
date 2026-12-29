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

import { registerMemory } from '../helpers/memory-agent.js';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  applicationContract,
  agentContract,
  memoryContract,
  proposerContract,
  reflectionContract,
  type JsonObject,
  type PluginContract,
} from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { configSchema as agentPiSchema } from '../../src/plugins/agent-pi/schema.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { lockDefinition } from '../../src/runtime/manager/definition-lock.js';
import { parseLockedConfig } from '../../src/runtime/evolution/schema.js';
import { object } from '../../src/shared/json.js';
import {
  resourcePath,
  assignPointer,
  parseCoveringRoots,
  pointerValue,
  resolveCoveringRoots,
} from '../../src/runtime/evolution/resources.js';

const proposerTargets = { include: { proposer: ['instructions'] } };
const reflectionFile = { configFile: './reflection.yaml' };

test('Reflection addresses escaped Schema keys while keeping snapshot paths portable', () => {
  const config: JsonObject = { 'prompt/sources': { 'my~file': 'before' } };
  const pointer = '/prompt~1sources/my~0file';
  assert.equal(pointerValue(config, pointer), 'before');
  assignPointer(config, pointer, 'after');
  assert.equal(object(config['prompt/sources'])['my~file'], 'after');
  assert.match(
    resourcePath('worker', pointer),
    /^bindings\/worker\/resources\/@[a-f0-9]{64}\/@[a-f0-9]{64}$/,
  );
  assert.throws(() => pointerValue(config, '/__proto__/x'), /Unsafe/);
});
async function fixture(t: TestContext, agents = ['backend']) {
  const root = await mkdtemp(join(tmpdir(), 'rsi-evolution-config-'));
  const registry = new Registry();
  t.after(async () => {
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const policyDir = join(root, 'policy');
  const recipeDir = join(await realpath(root), 'recipe');
  await mkdir(policyDir);
  await mkdir(recipeDir);
  await mkdir(join(policyDir, 'instructions'));
  await writeFile(join(policyDir, 'inherited.md'), 'policy prompt');
  await writeFile(join(recipeDir, 'override.md'), 'recipe prompt');
  await writeFile(
    join(policyDir, 'reflection.yaml'),
    JSON.stringify({ targets: proposerTargets }),
  );
  const file = { type: 'string', 'x-rsi-path': 'file' };
  function register(
    id: string,
    contract: PluginContract,
    properties: JsonObject = {},
  ) {
    registry.registerOperation({
      id,
      contract,
      configSchema: { type: 'object', properties, additionalProperties: false },
      async create() {
        throw new Error('Recipe loading must not create any instances');
      },
    });
  }
  registry.registerOperation({
    id: 'application.test',
    configSchema: { type: 'object', additionalProperties: false },
    contract: applicationContract,
    async create() {
      throw new Error('Recipe loading must not create any instances');
    },
  });
  register('proposer.test', proposerContract, {
    instructions: { type: 'string', 'x-rsi-path': 'directory' },
    prompt: file,
  });
  register('agent.test', agentContract, {
    mode: { type: 'string', enum: ['fast', 'precise'], 'x-rsi-tunable': true },
  });
  register('memory.test', memoryContract, {
    guide: file,
    resources: { type: 'object', properties: { a: file, b: file } },
  });
  registry.registerOperation({
    id: 'agent.pi',
    contract: agentContract,
    configSchema: agentPiSchema,
    async create() {
      throw new Error('unexpected activation');
    },
  });
  register('reflection.agent', reflectionContract, {
    agentRef: { type: 'string' },
    prompt: file,
  });
  register('reflection.test', reflectionContract);
  registerMemory(registry);
  const policy: JsonObject = {
    schemaVersion: 'rsi.policy/v1',
    id: 'evolution',
    input_schema: { type: 'object' },
    output_schema: true,
    require: {
      proposer: { contract: proposerContract.id },
      ...Object.fromEntries(
        agents.map((name) => [name, { contract: agentContract.id }]),
      ),
    },
    defaults: {
      bindings: {
        proposer: {
          plugin: 'proposer.test',
          config: { instructions: './instructions', prompt: './inherited.md' },
        },
        ...Object.fromEntries(
          agents.map((name) => [name, { plugin: 'agent.test' }]),
        ),
      },
    },
    steps: [
      {
        id: 'search',
        type: 'loop',
        maxIterations: 2,
        steps: [{ id: 'propose', type: 'invoke', use: 'proposer' }],
      },
    ],
    output: null,
  };
  const decl = {
    schemaVersion: 'rsi.recipe/v1',
    id: 'probe',
    application: { plugin: 'application.test' },
    policy: { id: 'evolution' },
  };
  const policyPath = join(policyDir, 'policy.yaml');
  registry.registerPolicy('evolution', policyPath);
  async function load(overrides: JsonObject) {
    await writeFile(policyPath, JSON.stringify(policy));
    return Recipe.fromJSON({ ...decl, ...overrides }, registry, {
      sourcePath: join(recipeDir, 'recipe.yaml'),
    });
  }
  return { root, registry, policy, policyDir, recipeDir, load };
}

test('overlapping Reflection members must agree on the linked route to their source', async (t) => {
  const f = await fixture(t);
  const alias = join(f.root, 'alias');
  await symlink(
    f.policyDir,
    alias,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const parent = {
    binding: 'writer',
    pointer: '/instructions',
    kind: 'directory',
    path: f.policyDir,
  } as const;
  const member = {
    binding: 'reader',
    pointer: '/prompt',
    kind: 'file',
    path: join(alias, 'inherited.md'),
  } as const;
  for (const entries of [
    [parent, member],
    [member, parent],
  ])
    await assert.rejects(
      resolveCoveringRoots(entries),
      /Inconsistent Reflection source aliases/,
    );
});

test('shared roots have a separate namespace from a binding named shared and keep previously recorded artifact paths', async (t) => {
  const f = await fixture(t);
  const owners = ['reader', 'writer'].map((binding) => ({
    binding,
    pointer: '/prompt',
    kind: 'file' as const,
    path: join(f.policyDir, 'inherited.md'),
  }));
  const [shared] = await resolveCoveringRoots(owners);
  assert.ok(shared);
  assert.match(shared.artifactPath, /^resources\/_shared\//);
  const name = shared.artifactPath.split('/').at(-1)!;
  const previous = { ...shared, artifactPath: 'resources/shared/' + name };
  assert.deepEqual(parseCoveringRoots([previous]), [previous]);
  const separate = {
    binding: 'shared',
    pointer: '/' + name,
    kind: 'file' as const,
    path: join(f.recipeDir, 'override.md'),
  };
  const roots = await resolveCoveringRoots([separate, ...owners.reverse()]);
  assert.deepEqual(
    roots.map((root) => root.artifactPath).sort(),
    [shared.artifactPath, previous.artifactPath].sort(),
  );
});

test('a custom Policy enables Memory by default and leaves Reflection off until the Recipe opts in', async (t) => {
  const f = await fixture(t);
  const unconfigured = await f.load({});
  assert.deepEqual(unconfigured.disabledEvolution, ['reflection']);
  assert.equal(unconfigured.reflection, undefined);
  assert.equal(unconfigured.memory?.config.agentRef, 'backend');
  object(f.policy.defaults).reflection = reflectionFile;
  assert.equal((await f.load({})).reflection, undefined);
  const recipe = await f.load({ reflection: true });
  assert.equal(recipe.memory?.evidenceView, 'training');
  assert.equal(recipe.reflection?.evidenceView, 'training');
  assert.equal(recipe.memory?.config.agentRef, 'backend');
  assert.equal(recipe.reflection?.config.agentRef, 'backend');
  assert.equal(recipe.bindings._evolutionAgent, undefined);
  assert.deepEqual(recipe.memory?.trigger, {
    on: 'policy-completed',
    every: 1,
  });
  assert.deepEqual(recipe.reflection?.trigger, { on: 'loop', every: 3 });
  assert.deepEqual(recipe.reflection?.targets, {});
  assert.deepEqual(recipe.memory?.consumers, ['proposer', 'backend']);
  assert.ok(recipe.memory);
  assert.equal(recipe.memory.writers, undefined);
  assert.equal('goal' in recipe.memory, false);
  assert.equal('goalFile' in recipe.memory, false);
});

test('an Agent-free Policy does not acquire a model dependency by default', async (t) => {
  const f = await fixture(t, []);
  const recipe = await f.load({});
  assert.equal(recipe.memory, undefined);
  assert.equal(recipe.bindings._evolutionAgent, undefined);
});

for (const agents of [[], ['first', 'second']]) {
  test(`evolution synthesizes one Pi binding for ${agents.length} declared Agents`, async (t) => {
    const f = await fixture(t, agents);
    const disabled = await f.load({ memory: false });
    assert.equal(disabled.reflection, undefined);
    assert.equal(disabled.bindings._evolutionAgent, undefined);
    object(f.policy.defaults).reflection = reflectionFile;
    const recipe = await f.load({
      reflection: true,
      ...(agents.length === 0 ? { memory: true } : {}),
    });
    assert.equal(recipe.memory?.config.agentRef, '_evolutionAgent');
    assert.equal(recipe.reflection?.config.agentRef, '_evolutionAgent');
    const agent = recipe.bindings._evolutionAgent;
    assert.equal(agent.pluginId, 'agent.pi');
    assert.equal(agent.config.model, '${MODEL_NAME}');
    assert.equal(agent.config.base_url, '${MODEL_ENDPOINT}');
    assert.equal(agent.config.api_key, '${MODEL_API_KEY}');
    assert.equal(
      Object.hasOwn(object(recipe.toJSON().bindings), '_evolutionAgent'),
      false,
    );
  });
}

test('only explicit Recipe files grant resource edits, regardless of the Policy preset', async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.recipeDir, 'reflection.yaml'),
    JSON.stringify({ targets: { include: { proposer: ['prompt'] } } }),
  );
  const defaults = object(f.policy.defaults);
  for (const fallback of [undefined, false, true, reflectionFile]) {
    if (fallback === undefined) delete defaults.reflection;
    else defaults.reflection = fallback;
    for (const override of [undefined, false, true, reflectionFile]) {
      const loaded = f.load(
        override === undefined ? {} : { reflection: override },
      );
      if (override === false || override === undefined) {
        assert.equal((await loaded).reflection, undefined);
      } else if (override === reflectionFile) {
        assert.deepEqual((await loaded).reflection?.targets, {
          proposer: { resources: ['/prompt'] },
        });
      } else {
        assert.deepEqual((await loaded).reflection?.targets, {});
      }
    }
  }
});

test('Reflection requires a resource or parameter after exclusions', async (t) => {
  const f = await fixture(t);
  const file = join(f.recipeDir, reflectionFile.configFile);
  for (const [declaration, reason] of [
    [{ targets: { config: {} } }, /fewer than 1 properties/],
    [{ targets: { config: { proposer: ['/prompt'] } } }, /tunable|protected/],
    [{ targets: { config: { absent: ['/foo'] } } }, /unknown binding/],
    [{ targets: {} }, /required property 'include'/],
    [
      { targets: { exclude: { proposer: '*' } } },
      /required property 'include'/,
    ],
    [{ targets: { include: {} } }, /fewer than 1 properties/],
    [{ targets: { parameters: {} } }, /fewer than 1 properties/],
    [{ targets: { parameters: { proposer: {} } } }, /fewer than 1 properties/],
    [
      { targets: { parameters: { unknown: { '/count': {} } } } },
      /parameters: unknown binding unknown/,
    ],
    [
      { targets: { parameters: { proposer: { '/prompt': {} } } } },
      /unprotected x-rsi-tunable/,
    ],
    [
      { targets: { parameters: { proposer: { '/prompt': { minimun: 0 } } } } },
      /property name|additional properties/,
    ],
    [
      { targets: { parameters: { backend: { '/mode': { enum: 'fast' } } } } },
      /must be array/,
    ],
    [
      {
        targets: {
          exclude: { backend: '*' },
          parameters: { backend: { '/mode': {} } },
        },
      },
      /excluded binding backend/,
    ],
    [{ targets: { include: [] } }, /must be object/],
    [{ targets: { include: null } }, /must be object/],
    [
      { targets: { include: { proposer: null } } },
      /targets\/include\/proposer/,
    ],
    [{ targets: { include: { proposer: [] } } }, /fewer than 1 items/],
    [
      { targets: { include: { proposer: ['*', 'prompt'] } } },
      /targets\/include\/proposer/,
    ],
    [
      {
        targets: {
          include: { proposer: ['instructions'] },
          exclude: { proposer: ['instructions'] },
        },
      },
      /must select at least one editable resource/,
    ],
    [
      { targets: { include: { proposer: '*' }, exclude: { proposer: ['*'] } } },
      /must select at least one editable resource/,
    ],
    [
      { targets: { include: { proposer: '*' }, exclude: { unknown: '*' } } },
      /exclude: unknown binding unknown/,
    ],
    [
      { targets: { include: { backend: ['*'], proposer: ['instructions'] } } },
      /backend: no local x-rsi-path resources/,
    ],
  ] as const) {
    await writeFile(file, JSON.stringify(declaration));
    await assert.rejects(f.load({ reflection: reflectionFile }), reason);
  }
});

test('Reflection locks independent file and parameter permissions for different bindings', async (t) => {
  const f = await fixture(t);
  const defaults = object(f.policy.defaults);
  object(object(defaults.bindings).backend).config = { mode: 'fast' };
  const parameters = { '/mode': { enum: ['fast', 'precise'] } };
  await writeFile(
    join(f.recipeDir, reflectionFile.configFile),
    JSON.stringify({
      targets: {
        include: { proposer: ['prompt'] },
        parameters: { backend: parameters },
      },
    }),
  );
  const recipe = await f.load({ reflection: reflectionFile });
  const locked = await lockDefinition(
    recipe,
    f.registry,
    new FileArtifacts(join(f.root, 'artifacts')),
    join(f.root, 'lock'),
  );
  assert.deepEqual(
    parseLockedConfig('reflection', locked.reflection!).targets,
    {
      proposer: { resources: ['/prompt'] },
      backend: { resources: [], parameters },
    },
  );
});

test('Reflection rejects explicitly included URLs and binding wildcards only select local paths', async (t) => {
  const f = await fixture(t);
  const bindings = object(object(f.policy.defaults).bindings);
  const proposer = object(object(bindings.proposer).config);
  proposer.prompt = 'https://example.invalid/prompt.md';
  const file = join(f.recipeDir, reflectionFile.configFile);
  for (const selection of ['*', ['*']]) {
    await writeFile(
      file,
      JSON.stringify({ targets: { include: { proposer: selection } } }),
    );
    assert.deepEqual(
      (await f.load({ reflection: reflectionFile })).reflection?.targets,
      {
        proposer: { resources: ['/instructions'] },
      },
    );
  }
  await writeFile(
    file,
    JSON.stringify({
      targets: {
        include: { proposer: ['prompt', 'instructions'] },
        exclude: { proposer: ['prompt'] },
      },
    }),
  );
  await assert.rejects(
    f.load({ reflection: reflectionFile }),
    /proposer\/prompt: cannot edit a remote URL/,
  );
  proposer.instructions = 'https://example.invalid/instructions';
  await writeFile(
    file,
    JSON.stringify({ targets: { include: { proposer: '*' } } }),
  );
  await assert.rejects(
    f.load({ reflection: reflectionFile }),
    /proposer: no local x-rsi-path resources/,
  );
});

test('explicit evolution Agent references select among multiple declared Agents', async (t) => {
  const f = await fixture(t, ['first', 'second']);
  for (const [kind, agentRef] of [
    ['memory', 'first'],
    ['reflection', 'second'],
  ]) {
    await writeFile(
      join(f.recipeDir, kind + '.yaml'),
      JSON.stringify({
        implementation: { config: { agentRef } },
        ...(kind === 'reflection'
          ? { targets: proposerTargets }
          : { session: { writers: { bindings: ['proposer'] } } }),
      }),
    );
  }
  const recipe = await f.load({
    memory: { configFile: './memory.yaml' },
    reflection: { configFile: './reflection.yaml' },
  });
  assert.equal(recipe.memory?.config.agentRef, 'first');
  assert.deepEqual(recipe.memory?.writers?.bindings, ['proposer']);
  assert.equal(recipe.reflection?.config.agentRef, 'second');
  assert.equal(recipe.bindings._evolutionAgent, undefined);
});

test('a shared Reflection exclusion accepts Memory even when the Recipe disables it', async (t) => {
  const f = await fixture(t);
  const configFile = './reflection.yaml';
  object(f.policy.defaults).reflection = { configFile };
  const file = join(f.policyDir, configFile);
  await writeFile(
    file,
    JSON.stringify({
      targets: proposerTargets,
      evidence: { excludeBindings: ['memory'] },
    }),
  );
  for (const memory of [true, false]) {
    const recipe = await f.load({ reflection: true, memory });
    assert.deepEqual(recipe.reflection?.observe.excludeBindings, ['memory']);
    assert.equal(
      recipe.reflection?.observe.bindings?.includes('memory'),
      memory,
    );
  }
  await writeFile(
    file,
    JSON.stringify({
      targets: proposerTargets,
      evidence: { includeBindings: ['memory'] },
    }),
  );
  await assert.rejects(
    f.load({ reflection: true, memory: false }),
    /includeBindings: unknown binding memory/,
  );
  await writeFile(
    file,
    JSON.stringify({
      targets: proposerTargets,
      evidence: { excludeBindings: ['typo'] },
    }),
  );
  await assert.rejects(
    f.load({ reflection: true, memory: false }),
    /excludeBindings: unknown binding typo/,
  );
});

test('inline Memory defaults preserve file semantics, paths and explicit overrides', async (t) => {
  const f = await fixture(t);
  const defaults = object(f.policy.defaults);
  const settings = {
    implementation: { ref: 'memory.test', config: { guide: './inherited.md' } },
    evidence: { view: 'execution', excludeSteps: ['search'] },
    targets: { include: ['proposer'] },
  };
  defaults.memory = settings;
  const inline = await f.load({});
  assert.equal(inline.memory?.config.guide, join(f.policyDir, 'inherited.md'));
  assert.deepEqual(inline.memory?.consumers, ['proposer']);
  assert.deepEqual(inline.memory?.observe.excludeSteps, ['steps/search']);
  assert.equal(
    (await f.load({ memory: true })).memory?.digest,
    inline.memory?.digest,
  );
  assert.equal((await f.load({ memory: false })).memory, undefined);

  await writeFile(join(f.recipeDir, 'custom.yaml'), 'library: separate\n');
  const custom = await f.load({ memory: { configFile: './custom.yaml' } });
  assert.equal(custom.memory?.library, 'separate');
  assert.equal(custom.memory?.evidenceView, 'training');

  const file = { configFile: './legacy.yaml' };
  await writeFile(join(f.policyDir, 'legacy.yaml'), JSON.stringify(settings));
  defaults.memory = file;
  assert.equal((await f.load({})).memory?.digest, inline.memory?.digest);
  const invalidSettings: JsonObject[] = [
    { ...settings, ...file },
    { targets: { unknown: [] } },
    {},
  ];
  for (const invalid of invalidSettings) {
    defaults.memory = invalid;
    await assert.rejects(f.load({}), /defaults\.memory/);
  }
  defaults.memory = { targets: { include: ['missing'] } };
  await assert.rejects(f.load({}), /memory\.targets\.include.*missing/);
});

test('Recipe toggles preserve or replace a Policy file and skip disabled configuration', async (t) => {
  const f = await fixture(t);
  object(f.policy.defaults).memory = { configFile: './memory.yaml' };
  object(f.policy.defaults).reflection = false;
  await writeFile(
    join(f.policyDir, 'memory.yaml'),
    JSON.stringify({
      library: 'policy-library',
      trigger: { on: 'after-step', step: 'propose', every: 2 },
      evidence: {
        view: 'training-summary',
        includeBindings: ['proposer'],
        excludeSteps: ['search'],
      },
      targets: { exclude: ['backend'] },
      implementation: { config: { agentRef: 'backend' } },
    }),
  );
  const inherited = await f.load({ memory: true });
  assert.equal(inherited.memory?.library, 'policy-library');
  assert.equal(inherited.memory?.config.agentRef, 'backend');
  assert.deepEqual(inherited.memory?.consumers, ['proposer']);
  assert.deepEqual(inherited.memory?.trigger, {
    on: 'after-step',
    step: 'propose',
    every: 2,
  });
  assert.deepEqual(inherited.memory?.observe.excludeSteps, ['steps/search']);
  assert.equal(inherited.bindings._evolutionAgent, undefined);
  await writeFile(
    join(f.recipeDir, 'memory.yaml'),
    JSON.stringify({
      implementation: {
        ref: 'memory.test',
        config: { guide: './override.md' },
      },
      library: 'team',
    }),
  );
  const override = await f.load({
    memory: { configFile: './memory.yaml' },
  });
  assert.equal(override.memory?.library, 'team');
  assert.equal(override.memory?.config.guide, join(f.recipeDir, 'override.md'));
  assert.deepEqual(override.memory?.trigger, {
    on: 'policy-completed',
    every: 1,
  });
  assert.equal(override.memory?.config.agentRef, undefined);
  assert.equal(override.reflection, undefined);
  await rm(join(f.policyDir, 'memory.yaml'));
  assert.equal((await f.load({ memory: false })).memory, undefined);
});

test('only changing the effective shared branch changes the Memory configuration digest', async (t) => {
  const f = await fixture(t, []);
  const load = async (sharedBranch?: string) => {
    await writeFile(
      join(f.recipeDir, 'memory.yaml'),
      JSON.stringify({
        shared: 'git@github.com:example/experience.git',
        sharedBranch,
      }),
    );
    return (await f.load({ memory: { configFile: './memory.yaml' } })).memory!;
  };
  const implicit = await load();
  assert.equal(implicit.sharedBranch, undefined);
  assert.equal((await load('arsi-memory')).digest, implicit.digest);
  assert.notEqual((await load('team/other')).digest, implicit.digest);
});

test('definition locks preserve evolution configurations, the library, Dreaming Policy and Agent settings across recovery', async (t) => {
  const f = await fixture(t, []);
  object(f.policy.defaults).reflection = reflectionFile;
  await writeFile(
    join(f.recipeDir, 'memory.yaml'),
    JSON.stringify({
      library: 'team',
      shared: 'git@github.com:example/experience.git',
      sharedBranch: 'team/findings',
      session: { writers: { reflection: true, watchdog: true } },
      categories: ['Testing', 'Recovery'],
      budget: { tokens: 32000 },
      history: ['verified'],
    }),
  );
  await writeFile(
    join(f.policyDir, 'reflection.yaml'),
    JSON.stringify({
      targets: proposerTargets,
      evidence: { window: 'cumulative' },
    }),
  );
  const recipe = await f.load({
    reflection: true,
    memory: { configFile: './memory.yaml' },
  });
  const store = new FileArtifacts(join(f.root, 'artifacts'));
  const dir = join(f.root, 'lock');
  const locked = await lockDefinition(recipe, f.registry, store, dir);
  const memory = parseLockedConfig('memory', locked.memory!),
    reflection = parseLockedConfig('reflection', locked.reflection!);
  assert.equal(memory.sharedBranch, 'team/findings');
  assert.throws(
    () => parseLockedConfig('memory', { ...memory, sharedBranch: 'bad:ref' }),
    /sharedBranch/,
  );
  // Earlier definition locks can contain an empty target set.
  assert.deepEqual(
    parseLockedConfig('reflection', {
      ...object(locked.reflection!),
      targets: {},
    }).targets,
    {},
  );
  assert.equal(memory.evidenceView, 'training');
  assert.equal(reflection.evidenceView, 'training');
  assert.equal(reflection.evidenceWindow, 'cumulative');
  assert.equal(memory.library, 'team');
  assert.equal(memory.policy?.id, 'policy.memory.dreaming');
  assert.deepEqual(memory.writers, { reflection: true, watchdog: true });
  assert.deepEqual(memory.categories, ['Testing', 'Recovery']);
  assert.deepEqual(memory.history, ['verified']);
  assert.equal(memory.budget.tokens, 32000);
  assert.equal(
    object(locked.plugins)['agent.pi'],
    f.registry.identity('agent.pi'),
  );
  await rm(join(f.recipeDir, 'memory.yaml'));
  const recovered = await Recipe.fromJSON(locked.recipe, f.registry, {
    sourcePath: recipe.sourcePath,
    policy: recipe.policy,
    lockedEvolution: true,
    memory,
    reflection,
  });
  const retried = await lockDefinition(
    recovered,
    f.registry,
    store,
    dir,
    { ref: 'retry-probe' },
    locked,
  );
  assert.deepEqual(retried.memory, locked.memory);
  assert.equal(recovered.reflection?.evidenceView, 'training');
  assert.equal(recovered.reflection?.evidenceWindow, 'cumulative');
  assert.deepEqual(retried.reflection, locked.reflection);
  assert.equal(
    recovered.bindings._evolutionAgent!.config.model,
    '${MODEL_NAME}',
  );
  assert.equal('goal' in memory, false);
  assert.equal('goalFile' in memory, false);
  assert.equal(await readFile(reflection.goalFile, 'utf8'), reflection.goal);
  const enabled = await f.load({ memory: true });
  const defaultLock = await lockDefinition(
    enabled,
    f.registry,
    store,
    join(f.root, 'empty-lock'),
  );
  const defaults = parseLockedConfig('memory', defaultLock.memory!);
  assert.equal(defaults.library, 'default');
  assert.equal(defaults.maxMaterialBytes, 262144);
  assert.equal(defaults.writers, undefined);
  assert.equal(defaults.trigger.on, 'policy-completed');
});

test('invalid evolution declarations, resources, filters and parallel triggers reject before execution', async (t) => {
  const f = await fixture(t);
  const steps = f.policy.steps;
  assert.ok(Array.isArray(steps));
  steps.push({ id: 'propose', type: 'invoke', use: 'proposer' });
  steps.push({
    id: 'fanout',
    type: 'foreach',
    foreach: [1, 2],
    as: 'item',
    key: '${{ item }}',
    concurrency: 2,
    steps: [{ id: 'inside', type: 'invoke', use: 'proposer' }],
  });
  for (const [kind, configuration, reason] of [
    [
      'memory',
      { implementation: { config: { agentRef: 'proposer' } } },
      /agentRef/,
    ],
    [
      'memory',
      { trigger: { on: 'after-step', step: 'inside' } },
      /parallel foreach/,
    ],
    ['memory', { trigger: { on: 'loop', step: 'search' } }, /trigger/],
    ['memory', { trigger: { every: 0 } }, /every/],
    ['memory', { trigger: { on: 'before-step' } }, /step/],
    [
      'memory',
      { trigger: { on: 'loop-end', step: 'search' } },
      /on|step|required/,
    ],
    [
      'memory',
      { trigger: { on: 'after-step', step: 'propose' } },
      /ambiguous/i,
    ],
    ['memory', { trigger: { on: 'loop-end' } }, /trigger/],
    ['memory', { trigger: { on: 'loop-iteration' } }, /trigger/],
    ['memory', { trigger: { on: 'experiment-end' } }, /trigger/],
    ['memory', { evidence: { window: 'cumulative' } }, /window/],
    [
      'reflection',
      { targets: proposerTargets, evidence: { window: 'unknown' } },
      /window/,
    ],
    [
      'memory',
      { evidence: { excludeSteps: ['absent'] } },
      /Unknown runtime evolution step/,
    ],
    ['memory', { targets: { include: ['absent'] } }, /unknown binding/],
    ['memory', { directory: './override.md' }, /directory/],
    ['memory', { goal: './override.md' }, /goal/],
    ['memory', { library: '../private' }, /library/i],
    ['memory', { recommendation: false }, /recommendation/],
    [
      'memory',
      { session: { writers: { bindings: ['absent'] } } },
      /unknown binding/,
    ],
    ['memory', { session: { writers: { watchdog: 1 } } }, /boolean/],
    ['memory', { trigger: { on: 'policy-completed', every: 2 } }, /every/],
    ['memory', { history: ['../foreign'] }, /history/],
    ['memory', { budget: { tokens: 0 } }, /tokens/],
    ['memory', { evidence: { maxMaterialBytes: 0 } }, /maxMaterialBytes/],
    [
      'reflection',
      { targets: { ...proposerTargets, exclude: { proposer: ['absent'] } } },
      /not declared/,
    ],
    [
      'reflection',
      { targets: { include: { absent: ['*'] } } },
      /unknown binding/,
    ],
    [
      'reflection',
      { targets: proposerTargets, trigger: { afterPolicy: true } },
      /additional properties/,
    ],
  ] as const) {
    await writeFile(
      join(f.recipeDir, 'invalid.yaml'),
      JSON.stringify(configuration),
    );
    await assert.rejects(
      f.load({ [kind]: { configFile: './invalid.yaml' } }),
      reason,
    );
  }
  await assert.rejects(f.load({ memory: { enabled: false } }), /recipe/);
});
