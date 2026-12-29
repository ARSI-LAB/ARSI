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
  ExperimentDetails,
  ExperimentUpdates,
  MetricObservation,
  MetricRecord,
} from './observation.js';

export const dashboardViews = [
  'calls',
  'candidates',
  'measurements',
  'overview',
  'results',
] as const;
export type DashboardView = (typeof dashboardViews)[number];
export interface ViewFilters {
  offset?: number;
  call?: string;
  candidate?: string;
  measurement?: string;
  search?: string;
  session?: string;
  stage?: string;
  status?: string;
  components?: string;
}
export interface HarnessStage {
  session: string;
  variant: 'Base' | 'Invariant' | 'Domain' | 'Composed';
}
/** Only experiment-owned references. Retests and search winners are evidence, not implicit selections. */
export interface Delivery {
  candidates: string[];
  measurementRefs: string[];
  missingMeasurements: string[];
  conflict?: boolean;
  noFeasible?: boolean;
  retestRef?: string;
  confirmation?: string;
  finalFeasible?: boolean;
  baselineRef?: string;
  searchBest?: string;
}
export interface ViewPage extends ExperimentUpdates {
  delivery: Delivery;
  generated: number;
  total: number;
  offset: number;
  visible: string[];
  sessions: string[];
  stages: string[];
  components: string[];
  statuses: string[];
  isHarness: boolean;
  candidateNames: {
    ref: string;
    name: string;
    harness: HarnessStage | null;
    score: number | null;
    scoreRef?: string;
  }[];
  evaluationNames: {
    ref: string;
    name: string;
    harness: HarnessStage | null;
    task: string | null;
    stage: string;
  }[];
  scoreGroup: { name: string; unit: string; comparable: boolean } | null;
  columns: MetricObservation[];
  details?: ExperimentDetails;
  metrics?: MetricRecord[];
  warning?: string;
}
