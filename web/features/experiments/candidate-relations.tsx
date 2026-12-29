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
import type { CandidateSummary } from '../../api/observation-client';
import { Pagination } from '../../components/observation-feedback';
import { metricLabel } from '../../../src/shared/observation/measurement-score.js';
import { scoreLabel } from '../../../src/shared/observation/record-identifiers.js';
import { useSessionLabels, useExperimentView } from './experiment-view';
import { route } from '../../app/routing';
import { useRoute, replaceRouteSelection } from '../../app/use-route';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';

export function CandidateRelations({
  id,
  candidates,
  selected,
}: {
  id: string;
  candidates: CandidateSummary[];
  selected?: string;
}): React.JSX.Element {
  const labels = useSessionLabels();
  const { search } = useRoute();
  const { page } = useExperimentView();
  const { scoreGroup: group, total, offset: pageOffset } = page;
  const primaryName = group?.name;
  const scores = new Map(page.candidateNames.map((item) => [item.ref, item]));
  const delivered = new Set(page.delivery.candidates);
  const candidateByRef = new Map(
    candidates.map((candidate) => [candidate.ref, candidate]),
  );

  const visible = page.visible.map((ref) => candidateByRef.get(ref)!);
  const name = (ref: string): string => labels.candidate(ref);
  return (
    <section className="candidate-version-list" aria-label="Candidate versions">
      <label className="browser-search">
        Search versions
        <input
          type="search"
          value={search ?? ''}
          placeholder="Version or candidate ID"
          onChange={(event) =>
            replaceRouteSelection({ search: event.target.value, offset: 0 })
          }
        />
      </label>

      <Table className="candidate-version-table">
        <TableHeader>
          <TableRow>
            <TableHead>Version</TableHead>
            <TableHead>From</TableHead>
            <TableHead title={group ? metricLabel(group) : undefined}>
              {primaryName === 'outputThroughput' ? 'Throughput' : 'Score'}
            </TableHead>
            <TableHead title="Change compared with parent">Δ</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.map((item) => {
            const row = scores.get(item.ref);
            const value = row?.score;
            const parentValue = item.parentRef
              ? scores.get(item.parentRef)?.score
              : null;
            const delta =
              group?.comparable && value != null && parentValue != null
                ? value - parentValue
                : null;
            return (
              <TableRow
                key={item.ref}
                onClick={(event) => {
                  if (
                    (event.target as HTMLElement).closest('a, button') ||
                    window.getSelection()?.toString()
                  )
                    return;
                  event.currentTarget
                    .querySelector<HTMLAnchorElement>('.candidate-version-link')
                    ?.click();
                }}
                data-selected={item.ref === selected ? 'true' : undefined}
              >
                <TableCell>
                  <a
                    className="candidate-version-link"
                    href={route(id, 'candidates', item.ref, undefined, {
                      search,
                      offset: pageOffset,
                    })}
                    aria-current={item.ref === selected ? 'true' : undefined}
                  >
                    {name(item.ref)}
                    {delivered.has(item.ref) ? (
                      <span className="candidate-final-label">Final</span>
                    ) : null}
                  </a>
                </TableCell>
                <TableCell>
                  {item.parentRef ? (
                    candidateByRef.has(item.parentRef) ? (
                      <a
                        className="text-link"
                        href={route(
                          id,
                          'candidates',
                          item.parentRef,
                          undefined,
                          { search, offset: pageOffset },
                        )}
                      >
                        {name(item.parentRef)}
                      </a>
                    ) : (
                      <span title={item.parentRef}>Unavailable</span>
                    )
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell>
                  {value == null || !row?.scoreRef ? (
                    '—'
                  ) : (
                    <a
                      className="text-link"
                      href={route(id, 'measurements', undefined, undefined, {
                        measurement: row.scoreRef,
                      })}
                      title="View source evaluation"
                    >
                      {scoreLabel(value)}
                    </a>
                  )}
                </TableCell>
                <TableCell>
                  {delta === null
                    ? '—'
                    : `${delta > 0 ? '+' : delta < 0 ? '−' : ''}${scoreLabel(Math.abs(delta))}`}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {!total ? <p className="empty-state">No matching versions.</p> : null}
      <p className="muted">
        Δ shows the change from the parent.
        {group && delivered.size > 0
          ? ' Final scores use the evaluation returned by the Policy. Other scores use the latest evaluation in this group.'
          : ''}
        {group ? ` Metric: ${metricLabel(group)}.` : ''}
      </p>
      <Pagination
        page={{
          items: visible,
          total: total,
          nextOffset: pageOffset + 50 < total ? pageOffset + 50 : null,
        }}
        offset={pageOffset}
        setOffset={(value) => replaceRouteSelection({ offset: value })}
      />
    </section>
  );
}
