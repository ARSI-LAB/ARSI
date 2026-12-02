import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseKernelContract, type KernelContract } from 'arsi-evaluator';
import type { JsonObject } from '../../contracts/index.js';
import type { OperatorbenchInput } from '../../contracts/plugin-types/operatorbench.js';
import type { KernelExecution } from '../shared/kernel-execution.js';
import { object, string } from '../../shared/json.js';

export type PreparedOperatorCase = {
  format?: KernelExecution['format'];
  operation: OperatorbenchInput['action'];
  taskId: string;
  seed: number;
  contract: KernelContract;
  candidateSha256: string;
  referenceSha256: string;
  replaySha256?: string;
  sourceInventory: {
    entryFile: string;
    files: { path: string; sha256: string }[];
    mutablePaths: string[];
  };
};

export async function prepareOperatorCase({
  task,
  selected,
  execution,
  manifest,
  operation,
  editablePaths,
  assessedHotspots,
}: {
  task: { definition: JsonObject; reference: Uint8Array; replay?: Uint8Array };
  selected: { id: string; seed: number };
  execution: KernelExecution;
  manifest: string;
  operation: OperatorbenchInput['action'];
  editablePaths: string[];
  assessedHotspots?: JsonObject;
}): Promise<PreparedOperatorCase> {
  const data = dirname(manifest);
  const contract = parseKernelContract({
    ...object(task.definition.contract),
    caseId: selected.id,
  });
  const replay = operation === 'full-call' ? task.replay : undefined;
  if (operation === 'full-call' && !replay)
    throw new Error('Full-call evaluation requires task.replay: replay.py');
  const root = await realpath(execution.directory);
  await mkdir(data, { recursive: true });
  for (const file of execution.sourceFiles) {
    const sourceFile = join(root, file.path);
    if ((await realpath(sourceFile)) !== sourceFile)
      throw new Error(
        `Operator sourcePath contains a symbolic link: ${file.path}`,
      );
    const source = await readFile(sourceFile);
    if (createHash('sha256').update(source).digest('hex') !== file.sha256)
      throw new Error(`Operator source digest mismatch: ${file.path}`);
    const staged = join(data, 'candidate', file.path);
    await mkdir(dirname(staged), { recursive: true });
    await writeFile(staged, source);
  }
  await writeFile(join(data, 'problem.py'), task.reference);
  if (replay) await writeFile(join(data, 'replay.py'), replay);
  await writeFile(
    manifest,
    JSON.stringify({
      tasks: [
        {
          id: selected.id,
          problem: 'problem.py',
          ...(replay && { replay: 'replay.py' }),
          candidateRoot: 'candidate',
          candidate: `candidate/${execution.sourcePath}`,
          files: execution.sourceFiles
            .filter((file) => file.path !== execution.sourcePath)
            .map((file) => `candidate/${file.path}`)
            .sort(),
          referenceKind: 'pytorch',
          ...(execution.format === 'ascendc' && { format: execution.format }),
          ...(assessedHotspots && { assessedHotspots }),
          contract,
        },
      ],
    }),
  );
  return {
    format: execution.format,
    operation,
    taskId: selected.id,
    seed: selected.seed,
    contract,
    candidateSha256: string(
      execution.sourceFiles.find((file) => file.path === execution.sourcePath)
        ?.sha256,
    ),
    ...(replay && {
      replaySha256: createHash('sha256').update(replay).digest('hex'),
    }),
    referenceSha256: createHash('sha256').update(task.reference).digest('hex'),
    sourceInventory: {
      entryFile: execution.sourcePath,
      files: execution.sourceFiles,
      mutablePaths: editablePaths,
    },
  };
}
