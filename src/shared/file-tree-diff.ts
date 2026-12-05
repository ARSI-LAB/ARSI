import type { FileTreeFile } from '../contracts/models/file-tree.js';

export function filesByPath(files: FileTreeFile[]): Map<string, FileTreeFile> {
  return new Map(files.map((file) => [file.path, file]));
}

export function* changedFilePaths(
  before: ReadonlyMap<string, FileTreeFile>,
  after: ReadonlyMap<string, FileTreeFile>,
): Generator<string> {
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const previous = before.get(path);
    const next = after.get(path);
    if (previous?.base64 !== next?.base64 || previous?.mode !== next?.mode)
      yield path;
  }
}
