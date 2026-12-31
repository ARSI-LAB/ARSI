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
import { route } from '../../app/routing';
import { useRoute } from '../../app/use-route';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { useExperimentView, useSessionLabels } from './experiment-view';
import { primaryScore } from '../../../src/shared/observation/measurement-score.js';
import { scoreLabel } from '../../../src/shared/observation/record-identifiers.js';

export function HarnessCandidates({
  id,
  candidates,
  selected,
}: {
  id: string;
  candidates: CandidateSummary[];
  selected?: string;
}): React.JSX.Element {
  const labels = useSessionLabels();
  const { candidateCell } = useRoute();
  let selectionShown = false;
  const {
    page: { measurements: records },
  } = useExperimentView();
  const sessions = [
    ...new Set(
      [
        ...records.map((m) => labels.harness(m.ref)?.session),
        ...candidates.map((c) => labels.candidateStage(c.ref)?.session),
      ].filter((r): r is string => !!r),
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return (
    <>
      <Table className="harness-candidates-table">
        <TableHeader>
          <TableRow>
            <TableHead>Session / Task</TableHead>
            {['Base', 'Invariant', 'Domain', 'Composed'].map((v) => (
              <TableHead key={v}>{v}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sessions.map((session) => {
            const evaluations = records.filter(
              (m) => labels.harness(m.ref)?.session === session,
            );
            const tasks = [
              ...new Set(
                evaluations
                  .map((m) => labels.task(m.ref))
                  .filter((t): t is string => !!t),
              ),
            ];
            return (
              <TableRow key={session}>
                <TableCell>
                  <strong className="harness-round-label">{session}</strong>
                  <div className="harness-result-task muted">
                    {tasks.map((task) => (
                      <span key={task}>{task.replace(/^workbuddy\//, '')}</span>
                    ))}
                  </div>
                </TableCell>
                {(['Base', 'Invariant', 'Domain', 'Composed'] as const).map(
                  (variant) => {
                    const matching = evaluations.filter(
                      (m) => labels.harness(m.ref)?.variant === variant,
                    );
                    const refs = [
                      ...new Set([
                        ...matching.map((m) => m.candidateRef),
                        ...candidates
                          .filter((c) => {
                            const stage = labels.candidateStage(c.ref);
                            return (
                              stage?.session === session &&
                              stage.variant === variant
                            );
                          })
                          .map((c) => c.ref),
                      ]),
                    ];
                    return (
                      <TableCell key={variant}>
                        <div className="harness-score-list">
                          {refs.length
                            ? refs.map((ref, index) => {
                                const cell = `${session}:${variant}:${ref}`;
                                const isSelected =
                                  selected === ref &&
                                  !selectionShown &&
                                  (!candidateCell || candidateCell === cell);
                                if (isSelected) selectionShown = true;
                                return (
                                  <a
                                    key={ref}
                                    className="harness-version"
                                    aria-current={
                                      isSelected ? 'true' : undefined
                                    }
                                    href={route(
                                      id,
                                      'candidates',
                                      ref,
                                      undefined,
                                      { candidateCell: cell },
                                    )}
                                  >
                                    {refs.length > 1 ? (
                                      <span className="muted">
                                        Candidate {index + 1}
                                      </span>
                                    ) : null}
                                    <strong>
                                      {matching
                                        .filter((m) => m.candidateRef === ref)
                                        .map((m) => {
                                          const score = primaryScore(m);
                                          return score === null
                                            ? '—'
                                            : scoreLabel(score);
                                        })
                                        .join(' / ') || 'Not evaluated'}
                                    </strong>
                                    <span className="sr-only">
                                      {' '}
                                      {session} {variant}
                                    </span>
                                  </a>
                                );
                              })
                            : '—'}
                        </div>
                      </TableCell>
                    );
                  },
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}
