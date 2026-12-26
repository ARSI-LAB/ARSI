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

import { saveFile } from './native/format.js';
import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import type { ArtifactStore, JsonObject } from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { checkSourceTree, projectResources } from '../shared/harness-source.js';
import { checkHarnessInventory } from '../shared/harness-inventory.js';
import { resolveSolverResources, solverResourceFormat } from 'arsi-evaluator';

type File = solverResourceFormat.ResourceFile;
const decode = (file: File) =>
  object(JSON.parse(Buffer.from(file.data, 'base64').toString('utf8')));

// A plugin or Skill is one resource even when the two trees contain disjoint files.
function resourceId(path: string) {
  const [role, name] = path.split('/');
  return name ? role + '/' + name : role;
}

async function mergeInventory(
  name: string,
  baseline: string | undefined,
  extra: string,
  destination: string,
  options: JsonObject,
  fromList: boolean,
) {
  if (baseline) await checkSourceTree(baseline);
  await checkSourceTree(extra);
  if (baseline)
    await resolveSolverResources(
      name,
      { path: baseline },
      baseline,
      {},
      undefined,
      undefined,
      checkHarnessInventory,
    );
  const previous = baseline
    ? await solverResourceFormat.collectFiles(baseline, undefined, true)
    : [];
  const incoming = await solverResourceFormat.collectFiles(
    extra,
    undefined,
    true,
  );
  const conflict = (id: string) =>
    new Error(
      'Harness resource conflict between Application baseline and Evaluator: ' +
        id,
    );
  const keys = new Set(previous.map((f) => resourceId(f.path).toLowerCase()));
  // SDK resource lists may carry a packaged host. An existing host belongs to the user.
  const defaults = new Map(
    fromList && previous.length
      ? (await solverResourceFormat.defaultResourceFiles(name)).map((f) => [
          f.path,
          f.data,
        ])
      : [],
  );
  const files = [...previous];
  for (const file of incoming) {
    if (
      defaults.get(file.path) === file.data &&
      keys.has(resourceId(file.path).toLowerCase())
    )
      continue;
    const id = resourceId(file.path);
    if (keys.has(id.toLowerCase())) {
      const states = files.find((f) => f.path === 'activation.json');
      if (file.path !== 'activation.json' || !states) throw conflict(id);
      const first = decode(states),
        second = decode(file);
      const ids = new Set(Object.keys(first).map((k) => k.toLowerCase()));
      for (const key of Object.keys(second))
        if (ids.has(key.toLowerCase())) throw conflict(key);
      states.data = Buffer.from(
        JSON.stringify({ ...first, ...second }),
      ).toString('base64');
    } else files.push(file);
  }
  await mkdir(destination, { recursive: true, mode: 0o700 });
  for (const file of files) await saveFile(destination, file);
  // Validate the whole tree, including cross-source MCP conflicts and disabled entries.
  await resolveSolverResources(
    name,
    {
      path: destination,
      ...(object(options.resources ?? {}).mcpServers
        ? { mcpServers: object(options.resources).mcpServers }
        : {}),
    },
    destination,
    options,
    undefined,
    undefined,
    checkHarnessInventory,
  );
  return destination;
}

export async function mergeBaseline({
  app,
  name,
  options,
  base,
  extra,
  work,
  fromList,
  artifacts,
}: {
  app: JsonObject;
  name: string;
  options: JsonObject;
  base: string;
  extra: string;
  work: string;
  fromList: boolean;
  artifacts?: Pick<ArtifactStore, 'materialize'>;
}) {
  const project = app.root === 'project';
  const baseline = object(app.baseline ?? {});
  if (baseline.artifactRef !== undefined) {
    if (Object.keys(baseline).length !== 1)
      throw new Error('Expected a single Application baseline source');
    if (!artifacts)
      throw new Error('Supply an experiment id to merge baseline.artifactRef');
    if (project && app.resources)
      throw new Error('Project artifact already owns its resources');
    const tree = join(work, 'original');
    await artifacts.materialize(string(baseline.artifactRef), tree);
    if (project) {
      const resources = await projectResources(
        tree,
        new AbortController().signal,
      );
      if (resources) app.resources = resources;
    }
    app.baseline = { directory: project ? join(tree, 'source') : tree };
  }
  if (
    !project &&
    baseline.artifactRef === undefined &&
    (typeof baseline.directory !== 'string' ||
      Object.keys(baseline).length !== 1)
  )
    throw new Error('Expected one Application baseline directory');
  const current = project
    ? app.resources
    : object(app.baseline ?? {}).directory;
  const merged = await mergeInventory(
    name,
    current ? resolve(base, string(current)) : undefined,
    extra,
    join(work, 'merged'),
    options,
    fromList,
  );
  if (project) app.resources = merged;
  else app.baseline = { directory: merged };
}
