import { candidateResourceDigest } from './resources.js';
import { parseFileTree, type RuntimeContext } from '../../contracts/index.js';
import type { HarnessConfig } from './schema.js';

import { checkSourceTree, projectResources } from '../shared/harness-source.js';
export { checkSourceTree } from '../shared/harness-source.js';
export async function projectBaseline(
  config: HarnessConfig,
  services: RuntimeContext,
) {
  const baseline = config.baseline;
  if (!baseline) throw new Error('Project requires source');
  if ('artifactRef' in baseline) {
    if (config.resources)
      throw new Error('Project artifact already owns its resources');
    return baseline;
  }
  const capture = async (directory: string, prefix: string) => {
    const ref = await services.artifacts.capture(directory);
    return parseFileTree(await services.artifacts.readJson(ref)).files.map(
      (file) => ({ ...file, path: prefix + '/' + file.path }),
    );
  };
  if (config.resources)
    await candidateResourceDigest(
      config.resources,
      config.harness,
      services.signal,
    );
  await checkSourceTree(baseline.directory, services.signal);
  const files = [
    ...(config.resources ? await capture(config.resources, 'resources') : []),
    ...(await capture(baseline.directory, 'source')),
  ];
  return {
    artifactRef: await services.artifacts.putJson({ kind: 'file-tree', files }),
  };
}

export async function verifyProject(
  directory: string,
  signal: AbortSignal,
  harness?: string,
) {
  const resources = await projectResources(directory, signal);
  return {
    root: 'project',
    resourceDigest: resources
      ? await candidateResourceDigest(resources, harness, signal)
      : null,
  };
}
