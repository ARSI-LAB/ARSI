import test from 'node:test';
import assert from 'node:assert/strict';
import { Registry } from '../../src/runtime/registry/index.js';
import { proposerDefinition } from '../../src/plugins/proposer-agent/index.js';
import {
  resolvePluginSource,
  privateSource,
} from '../../src/runtime/loaders/plugin-sources.js';
import { collectDependencies } from '../../src/runtime/services/plugin-execution/dependencies.js';
import { buildPlugin } from '../../src/runtime/services/plugin-execution/build.js';
import { digest } from '../../src/shared/json.js';
const registry = new Registry();
registry.registerOperation(proposerDefinition);
const id = proposerDefinition.id;
test('modifies only the copied proposer and rejects stale source identity', async () => {
  const identity = registry.identity(id);
  await assert.rejects(resolvePluginSource(id, 'stale'), /identity|matching/);
  const source = await resolvePluginSource(id, identity);
  const original = digest(source.files);
  const copy = privateSource(source, ['src/shared/excerpt.ts']);
  const path = 'internal/src/shared/excerpt.ts';
  assert.match(copy.files[path], /function excerpt/);
  copy.files[path] = "export function excerpt(){return 'private'}";
  copy.files['src/plugins/proposer-agent/service.ts'] =
    "import {excerpt} from '../../../internal/src/shared/excerpt.js';export const createProposerAgent=async()=>({dispose:async()=>{},execute:async()=>({status:'no-change' as const,candidateRef:'parent',diffRef:null,rationale:excerpt()})})";
  const artifact = await buildPlugin(
    {
      files: copy.files,
      npm: { yaml: '2.9.1', ajv: '8.20.0' },
      config: { prompt: 'prompt.md' },
      samples: [
        {
          input: { parent: 'parent', goal: 'test', evidenceRefs: [] },
          output: {
            status: 'no-change',
            candidateRef: 'parent',
            diffRef: null,
            rationale: 'private',
          },
        },
      ],
    },
    new AbortController().signal,
  );
  assert.equal(artifact.metadata.id, id);
  assert.equal(
    digest(artifact.metadata.contract),
    digest(proposerDefinition.contract),
  );
  assert.notEqual(artifact.sourceDigest, original);
  assert.equal(
    digest((await resolvePluginSource(id, identity)).files),
    original,
  );
});
test('denies undeclared dynamic paths, missing resources and unauthorized dependencies', () => {
  for (const code of [
    "import('yaml')",
    'import(process.argv[1])',
    "export * from './missing.js'",
    "import type {X} from 'foreign'",
    "require('x')",
  ]) {
    assert.throws(
      () => collectDependencies({ files: { 'index.ts': code } }),
      /import|dependency/,
    );
  }
  assert.throws(
    () =>
      collectDependencies({
        files: { 'index.ts': '' },
        resources: ['missing.yaml'],
      }),
    /resource/,
  );
});
import { PluginDraft } from '../../src/runtime/evolution/plugin-tools.js';
import { textFile } from '../../src/runtime/evolution/plugin-scaffold.js';
import type {
  FileTreeArtifact,
  JsonObject,
} from '../../src/contracts/index.js';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('E06 only verified copies can retain an implementation identity', async () => {
  const signal = AbortSignal.timeout(30000);
  const contract = proposerDefinition.contract;
  const draft = new PluginDraft({
    id: 'copy',
    grants: {
      edits: { bindings: { proposer: ['modify'] } },
      canExecute: true,
      immutable: [],
    },
    runtime: {
      execution: { trust: 'cooperative', minimumIsolation: [] },
      maxAddedBindings: 0,
      workerTimeoutSeconds: 10,
      npm: { yaml: '2.9.1', ajv: '8.20.0' },
    },
    bindings: { proposer: { plugin: id, config: {} } },
    scope: { plugins: { bindings: { proposer: ['modify'] } } },
    source: async () => resolvePluginSource(id, registry.identity(id)),
    known: () => contract,
    contractFor: () => contract,
  });
  const tree: FileTreeArtifact = { kind: 'file-tree', files: [] };
  async function run(name: string, input: JsonObject) {
    const { edits } = await draft.run(
      name,
      {
        binding: 'proposer',
        draftId: 'copy',
        snapshot: digest(tree),
        ...input,
      },
      tree,
      signal,
    );
    tree.files.push(...(edits ?? []));
  }
  await assert.rejects(
    run('plugin_scaffold', { id: 'other', contract: contract.id }),
    /Replacement denied/,
  );
  await run('plugin_scaffold', {
    id,
    source: true,
    contract: contract.id,
    privateHelpers: ['src/shared/excerpt.ts'],
  });
  const prefix = 'plugins/' + id + '/';
  const change = (path: string, text: string) => {
    const item = tree.files.find((file) => file.path === prefix + path)!;
    item.base64 = textFile(prefix + path, text).base64;
  };
  change(
    'src/plugins/proposer-agent/service.ts',
    "export const createProposerAgent=async()=>({dispose:async()=>{},execute:async()=>({status:'no-change' as const,candidateRef:'parent',diffRef:null,rationale:'new'})})",
  );
  const input = { plugin: id, config: { prompt: 'prompt.md' } };
  await run('plugin_bind', input);
  assert.equal((await draft.capture(tree, signal))[0]?.action, 'modify');
  change('src/shared/excerpt.ts', 'export const modified=true;');
  await assert.rejects(run('plugin_bind', input), /Read-only/);
  await assert.rejects(draft.capture(tree, signal), /Stale/);
});
test('rejects ambiguous source manifests, linked sources and modified source bytes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'arsi-source-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const identity = registry.identity(id);
  const source = await resolvePluginSource(id, identity);
  const path = join(directory, id + '.json');
  await writeFile(path, JSON.stringify(source));
  await assert.rejects(
    resolvePluginSource(id, identity, [directory]),
    /one matching/,
  );
  await writeFile(
    path,
    JSON.stringify({ ...source, files: { 'index.ts': 'forged' } }),
  );
  await assert.rejects(
    resolvePluginSource(id, identity, [directory]),
    /Invalid source identity/,
  );
  await rm(path);
  await symlink(directory, path, 'junction');
  await assert.rejects(
    resolvePluginSource(id, identity, [directory]),
    /link denied/,
  );
});
