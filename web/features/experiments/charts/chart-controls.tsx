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

import { QueryError } from '../../../components/observation-feedback';
import React from 'react';
export const format = (value: number): string =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });
export function QueryNotice({
  loading,
  error,
  refresh,
}: {
  loading: boolean;
  error: string;
  refresh: () => void;
}): React.JSX.Element {
  return (
    <>
      {loading ? (
        <p role="status" className="empty-state">
          Loading all recorded observations…
        </p>
      ) : null}
      <QueryError error={error} refresh={refresh} retryLabel="Retry charts" />
    </>
  );
}
export function WindowControls({
  offset,
  length,
  size,
  setOffset,
}: {
  offset: number;
  length: number;
  size: number;
  setOffset: (value: number) => void;
}): React.JSX.Element {
  return (
    <div className="pagination">
      <span>
        {length
          ? `${offset + 1}–${Math.min(offset + size, length)} of ${length} observations`
          : '0 observations'}
      </span>
      <div className="actions">
        <button
          className="quiet-button"
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - size))}
        >
          Previous observations
        </button>
        <button
          className="quiet-button"
          disabled={offset + size >= length}
          onClick={() => setOffset(offset + size)}
        >
          Next observations
        </button>
      </div>
    </div>
  );
}
