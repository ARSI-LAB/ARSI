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

import type {
  DoctorContext,
  DoctorRule,
  Operation,
} from '../../contracts/index.js';
import { fileApplicationDoctorRules } from '../shared/file-application/doctor.js';
import { kernelSourcePath } from '../shared/kernel-execution.js';

export function checkKernelApplication(
  context: DoctorContext,
  operation: Operation,
): DoctorRule[] {
  return fileApplicationDoctorRules(context, operation, {
    verification: 'verify-source',
    capability: 'kernel-source',
    entryFile: kernelSourcePath(context.binding.config.entryFile),
  });
}
