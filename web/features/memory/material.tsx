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

import React, { useCallback, useState } from 'react';
import type { MemoryCandidateLink } from '../../../src/contracts/models/experience.js';
import { sameCandidate } from '../../../src/shared/experience.js';
import { readMaterial } from '../../api/memory-client';
import { QueryError } from '../../components/observation-feedback';
import { useGuardedDialog } from '../../hooks/use-guarded-dialog';
import { usePolling } from '../../hooks/use-polling';
import { Icon } from './icons';
import { Input } from '../../components/ui/input';

function label(link: MemoryCandidateLink, name: string): string {
  const short = name.slice(link.sessionId.length + 1).split(' ')[0];
  const kind =
    link.kind === 'diff'
      ? 'Changes'
      : link.kind === 'evaluation'
        ? 'Evaluation'
        : 'Record';
  return /^[A-Z][0-9]+$/.test(short ?? '') ? kind + ' · ' + short : kind;
}

function displayText(text: string, link?: MemoryCandidateLink): string {
  if (!link) return text;
  try {
    const value: unknown = JSON.parse(text);
    if (link.kind === 'diff' && Array.isArray(value)) {
      const item: unknown = value.find((row) => row?.id === link.candidateId);
      if (
        item &&
        typeof item === 'object' &&
        'diff' in item &&
        typeof item.diff === 'string'
      )
        return item.diff;
    }
    return JSON.stringify(value, null, 2);
  } catch {
    return text;
  }
}

type Target = { ref: string; candidateId?: string; path?: string };
export function Material({
  library,
  selection,
  names,
  close,
}: {
  library: string;
  selection: string | MemoryCandidateLink[];
  names: Record<string, string>;
  close: () => void;
}): React.JSX.Element {
  const dialog = useGuardedDialog(false, false, close);
  const [target, setTarget] = useState<Target>(() => ({
    ref: typeof selection === 'string' ? selection : selection[0]!.evidenceId,
  }));
  const { ref, candidateId, path } = target;
  const [filter, setFilter] = useState('');
  const links = typeof selection === 'string' ? [] : selection;
  const current = links.find((item) => item.evidenceId === ref);
  const origins = links.filter(
    (item, i) => links.findIndex((other) => sameCandidate(other, item)) === i,
  );
  const related = current
    ? links.filter((link) => sameCandidate(link, current))
    : [];
  const snapshots = related.filter(
    (l, i) =>
      l.snapshot &&
      related.findIndex((other) => other.snapshot === l.snapshot) === i,
  );
  const load = useCallback(
    (signal: AbortSignal) =>
      readMaterial(
        library,
        ref,
        signal,
        candidateId ? { candidateId, ...(path ? { path } : {}) } : undefined,
      ),
    [library, ref, candidateId, path],
  );
  const { data, loading, error, refresh } = usePolling(
    JSON.stringify([library, target]),
    load,
    null,
    null,
    0,
  );
  const files = data?.files?.items.filter((item) =>
    item.path.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <dialog
      ref={dialog}
      className="memory-editor memory-material"
      aria-labelledby="memory-material-title"
      onCancel={close}
    >
      <header>
        <div>
          <h2 id="memory-material-title">
            {current
              ? 'Candidate ' + current.candidateId
              : (data?.name ?? 'Evidence')}
          </h2>
          <p>
            {library}
            {current
              ? ' · ' + current.experimentId + ' · ' + current.sessionId
              : data
                ? ' · ' + data.view
                : ''}
          </p>
        </div>
        <button
          type="button"
          className="memory-icon-button"
          aria-label="Close evidence"
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="memory-editor-body">
        {origins.length > 1 ? (
          <label className="memory-field">
            Recorded in
            <select
              value={origins.find((item) => related.includes(item))?.evidenceId}
              onChange={(event) => {
                setFilter('');
                setTarget({ ref: event.target.value });
              }}
            >
              {origins.map((item) => (
                <option key={item.evidenceId} value={item.evidenceId}>
                  {item.experimentId} · {item.sessionId} ·{' '}
                  {item.sourceId.slice(-10)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {current ? (
          <nav
            className="memory-candidate-actions"
            aria-label="Candidate evidence"
          >
            {related.map((item) => (
              <button
                key={item.evidenceId}
                title={names[item.evidenceId]}
                type="button"
                className="quiet-button"
                aria-pressed={!candidateId && item.evidenceId === ref}
                onClick={() => setTarget({ ref: item.evidenceId })}
              >
                {label(item, names[item.evidenceId] ?? '')}
              </button>
            ))}
            {snapshots.map((item, i) => (
              <button
                type="button"
                key={item.snapshot}
                className="quiet-button"
                aria-pressed={!!candidateId && item.evidenceId === ref}
                onClick={() =>
                  setTarget({
                    ref: item.evidenceId,
                    candidateId: item.candidateId,
                  })
                }
              >
                Files{snapshots.length > 1 ? ' ' + (i + 1) : ''}
              </button>
            ))}
            {!snapshots.length ? (
              <span className="muted">No source snapshot was shared.</span>
            ) : null}
          </nav>
        ) : null}
        {loading ? <p role="status">Loading evidence…</p> : null}
        <QueryError error={error} refresh={refresh} />
        {data?.files ? (
          <section className="memory-file-list">
            <strong>
              {data.files.mode === 'full' ? 'Full source' : 'Changed files'} ·{' '}
              {data.files.items.length} files
            </strong>
            {data.files.omitted ? (
              <p className="muted">
                {data.files.omitted} files excluded or over budget.
              </p>
            ) : null}
            <Input
              type="search"
              aria-label="Filter candidate files"
              placeholder="Filter files by path"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            {!files?.length ? (
              <p className="muted">No matching files.</p>
            ) : null}
            {files?.map((item) => (
              <button
                className="text-link"
                type="button"
                key={item.path}
                onClick={() => setTarget({ ...target, path: item.path })}
              >
                {item.path}
                {item.redacted ? ' · redacted' : ''}
              </button>
            ))}
          </section>
        ) : data ? (
          <>
            {path ? <strong>{path}</strong> : null}
            <pre tabIndex={0}>
              {path ? data.text : displayText(data.text, current)}
            </pre>
            {!candidateId ? <code>{ref}</code> : null}
          </>
        ) : null}
      </div>
    </dialog>
  );
}
