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

import React from 'react';
import type { JsonPreview } from '../../api/observation-client';

export function RecipeSnapshot({
  value,
}: {
  value: JsonPreview | null;
}): React.JSX.Element {
  if (!value)
    return <p className="empty-state">No recipe snapshot was recorded.</p>;
  return (
    <div className="section-stack">
      {value.truncated ? (
        <p className="filter-note" role="status">
          This saved JSON preview is truncated.
        </p>
      ) : null}
      <pre
        className="content-text recipe-source"
        tabIndex={0}
        aria-label="Saved recipe JSON"
      >
        <code>{value.text}</code>
      </pre>
    </div>
  );
}
