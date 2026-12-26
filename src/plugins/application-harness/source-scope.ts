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

export function editsSource(
  entries: readonly { path: string }[],
  declared?: boolean,
): boolean {
  const editable = entries.some(
    ({ path }) => path === 'source' || path.startsWith('source/'),
  );
  if (declared !== undefined && declared !== editable)
    throw new Error(
      'Application editSource contradicts the source paths in Target',
    );
  return editable;
}
