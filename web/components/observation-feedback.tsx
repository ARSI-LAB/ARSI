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

import {
  connectionError,
  connectionSnapshot,
  subscribeConnection,
} from '../api/connection-state';
import React, { useSyncExternalStore } from 'react';
import type { JsonPreview, Page } from '../api/observation-client';
export function Status({ value }: { value: string }): React.JSX.Element {
  return (
    <span className="status-badge" data-status={value}>
      {value}
    </span>
  );
}
export function Timestamp({
  value,
}: {
  value: string | null;
}): React.JSX.Element {
  return (
    <time dateTime={value ?? undefined}>
      {value ? new Date(value).toLocaleString() : 'Not recorded'}
    </time>
  );
}
export function Preview({
  label,
  value,
}: {
  label: string;
  value: JsonPreview | null;
}): React.JSX.Element {
  return (
    <section className="json-preview" aria-label={label}>
      <h4>
        {label}
        {value?.truncated ? ' · truncated preview' : ''}
      </h4>
      <pre tabIndex={0}>{value?.text ?? 'Not recorded'}</pre>
    </section>
  );
}
export function QueryError({
  error,
  refresh,
  retryLabel = 'Retry',
}: {
  error: string;
  refresh: () => void;
  retryLabel?: string;
}): React.JSX.Element | null {
  const disconnected = useSyncExternalStore(
    subscribeConnection,
    connectionSnapshot,
    () => false,
  );
  if (!error || (error === connectionError && disconnected)) return null;
  return (
    <div role="alert" className="error-notice">
      <span>{error} · Displayed data may be stale.</span>
      <button className="quiet-button" onClick={refresh}>
        {retryLabel}
      </button>
    </div>
  );
}

export function Feedback({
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
        <div role="status" className="loading-feedback">
          <span>Loading recorded facts…</span>
          <div className="loading-feedback-lines" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      ) : null}
      <QueryError error={error} refresh={refresh} />
    </>
  );
}
export function Pagination({
  page,
  offset,
  setOffset,
  pageSize = 50,
}: {
  pageSize?: number;
  page: Page<unknown>;
  offset: number;
  setOffset: (value: number) => void;
}): React.JSX.Element {
  if (offset === 0 && page.nextOffset === null)
    return (
      <p className="muted">
        {page.total} {page.total === 1 ? 'record' : 'records'}
      </p>
    );
  return (
    <div className="pagination">
      <span>
        {page.total === 0
          ? '0 records'
          : `${offset + 1}–${offset + page.items.length} of ${page.total}`}
      </span>
      <div className="actions">
        <button
          className="quiet-button"
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - pageSize))}
        >
          Previous
        </button>
        <button
          className="quiet-button"
          disabled={page.nextOffset === null}
          onClick={() => {
            if (page.nextOffset !== null) setOffset(page.nextOffset);
          }}
        >
          Next
        </button>
      </div>
    </div>
  );
}
