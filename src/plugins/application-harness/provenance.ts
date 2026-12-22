import { switches } from './activation.js';
import type { FileTreeFile } from '../../contracts/index.js';
import { changedFilePaths, filesByPath } from '../../shared/file-tree-diff.js';

// Compare the two immutable trees instead of trusting a worker-supplied origin.
// Paths are relative to the exported resources, including in joint projects.
export function resourceChanges(
  before: FileTreeFile[],
  after: FileTreeFile[],
  project: boolean,
  authored: boolean,
) {
  const view = (files: FileTreeFile[]) =>
    filesByPath(
      project
        ? files
            .filter((file) => file.path.startsWith('resources/'))
            .map((file) => ({ ...file, path: file.path.slice(10) }))
        : files,
    );
  const prior = view(before),
    next = view(after);
  const result = [];
  for (const path of changedFilePaths(prior, next)) {
    if (path === 'activation.json') {
      result.push(...switches(prior.get(path)?.base64, next.get(path)?.base64));
      continue;
    }
    const created = !prior.has(path);
    result.push({
      path,
      operation: created ? 'create' : !next.has(path) ? 'delete' : 'modify',
      origin: created
        ? authored
          ? 'arsi-authored'
          : 'candidate-created'
        : 'user-provided',
    });
  }
  return result;
}
