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

const ENVIRONMENT_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function expandGymEnvironment(
  value: string,
  field: string,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  return value.replace(ENVIRONMENT_REFERENCE, (_match, name: string) => {
    const replacement = environment[name];
    if (replacement === undefined)
      throw new Error(
        `gym ${field} references missing environment variable ${name}`,
      );
    return replacement;
  });
}
