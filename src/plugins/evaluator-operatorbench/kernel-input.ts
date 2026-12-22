import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseKernelContract, type KernelContract } from 'arsi-evaluator';
import type { JsonObject } from '../../contracts/index.js';
import type { OperatorbenchInput } from '../../contracts/plugin-types/operatorbench.js';
import type { KernelExecution } from '../shared/kernel-execution.js';
import { requireOperatorReplay } from '../shared/operator-task.js';
import { object, string } from '../../shared/json.js';

type IncumbentIdentity = {
  candidateRef: string;
  measurementRef: string;
  sha256: string;
};

type RecordedRanking = {
  profileLayouts: boolean;
  incumbent?: IncumbentIdentity & { source: string };
};

export type PreparedOperatorCase = {
  recorded?: { profileLayouts: boolean; incumbent?: IncumbentIdentity };
  format: KernelExecution['format'];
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
  recorded,
}: {
  task: { definition: JsonObject; reference: Uint8Array; replay?: Uint8Array };
  selected: { id: string; seed: number };
  execution: KernelExecution;
  manifest: string;
  operation: OperatorbenchInput['action'];
  editablePaths: string[];
  assessedHotspots?: JsonObject;
  recorded?: RecordedRanking;
}): Promise<PreparedOperatorCase> {
  const data = dirname(manifest);
  const contract = parseKernelContract({
    ...object(task.definition.contract),
    caseId: selected.id,
  });
  const replay =
    operation === 'full-call' || recorded
      ? requireOperatorReplay(task.replay)
      : undefined;
  if (
    recorded &&
    (execution.format !== 'ascendc' || execution.sourceFiles.length !== 1)
  )
    throw new Error(
      'Recorded ranking requires a single-file Ascend C task with replay.py',
    );
  const pair = recorded?.incumbent;
  const identity = pair && {
    candidateRef: pair.candidateRef,
    measurementRef: pair.measurementRef,
  };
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
  if (pair) {
    if (createHash('sha256').update(pair.source).digest('hex') !== pair.sha256)
      throw new Error('Paired incumbent source digest mismatch');
    await writeFile(join(data, 'incumbent.py'), pair.source);
  }
  if (replay) await writeFile(join(data, 'replay.py'), replay);
  await writeFile(
    manifest,
    JSON.stringify({
      tasks: [
        {
          id: selected.id,
          problem: 'problem.py',
          ...(replay && { replay: 'replay.py' }),
          ...(recorded && {
            recordedTiming: {
              profileLayouts: recorded.profileLayouts,
              ...(pair && {
                incumbent: { ...identity, source: 'incumbent.py' },
              }),
            },
          }),
          candidateRoot: 'candidate',
          candidate: `candidate/${execution.sourcePath}`,
          files: execution.sourceFiles
            .filter((file) => file.path !== execution.sourcePath)
            .map((file) => `candidate/${file.path}`)
            .sort(),
          referenceKind: 'pytorch',
          format: execution.format,
          ...(assessedHotspots && { assessedHotspots }),
          contract,
        },
      ],
    }),
  );
  return {
    format: execution.format,
    operation,
    ...(recorded && {
      recorded: {
        profileLayouts: recorded.profileLayouts,
        ...(pair &&
          identity && { incumbent: { ...identity, sha256: pair.sha256 } }),
      },
    }),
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
