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

import { constants } from 'node:fs';
import { access, lstat } from 'node:fs/promises';
import { missingInputError } from '../../../shared/doctor-check.js';
import type { DoctorRule } from '../../../contracts/index.js';

export function missingPath(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  if (
    'code' in error &&
    error.code === 'ENOENT' &&
    'path' in error &&
    typeof error.path === 'string'
  )
    return error.path;
  return missingPath(error.cause);
}

export function configurationDoctorRules(): DoctorRule[] {
  function isConfigurationValid(signal: AbortSignal): boolean {
    signal.throwIfAborted();
    return true;
  }
  return [
    {
      id: 'configuration',
      check: isConfigurationValid,
      reason: 'Correct the operation configuration.',
    },
  ];
}

export async function requireReadablePath(
  path: string,
  field: string,
  kind: 'file' | 'directory',
): Promise<void> {
  try {
    const stat = await lstat(path);
    if (kind === 'directory' ? !stat.isDirectory() : !stat.isFile())
      throw new Error(`Expected a regular ${kind}: ${path}`);
    await access(path, constants.R_OK);
  } catch (error) {
    if (missingPath(error))
      throw missingInputError({ field, kind, reference: path }, error);
    throw new Error(
      `Correct ${field} to point to a readable ${kind}: ${path}.`,
      { cause: error },
    );
  }
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
