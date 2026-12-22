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
  round?: string;
  stage?: string;
  status?: string;
  components?: string;
}
export interface HarnessStage {
  round: string;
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
  rounds: string[];
  stages: string[];
  components: string[];
  statuses: string[];
  isHarness: boolean;
  candidateNames: {
    ref: string;
    name: string;
    harness: HarnessStage | null;
    score: number | null;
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
