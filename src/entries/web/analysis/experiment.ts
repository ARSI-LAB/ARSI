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
  MetricRecord,
  MeasurementSummary,
} from '../../../contracts/observation.js';
import { recipeDelivery } from '../../../contracts/recipe.js';
import type { ObservationQueries } from '../../../runtime/services/observation.js';
import { buildRoundLabels, taskLabels } from './labels.js';
import { comparisonFromRecipe } from './policy-presentation.js';
import { loadRecords, type ExperimentRecords } from './records.js';
import { finalResults } from './final-results.js';
import { projectView } from './views.js';
import type {
  DashboardView,
  Delivery,
  ViewFilters,
  ViewPage,
} from '../../../contracts/dashboard.js';

function metricWarning(warning?: string) {
  const message =
    'Some measurement items are unavailable. Showing the remaining evidence.';
  return warning?.includes(message)
    ? warning
    : [warning, message].filter(Boolean).join(' ');
}
export interface Analysis {
  records: ExperimentRecords;
  labels: ReturnType<typeof buildRoundLabels>;
  policyRef: string | null;
  delivery: Delivery;
  details?: ExperimentDetails;
  metrics?: MetricRecord[];
  warning?: string;
}
type Revision = NonNullable<
  Awaited<ReturnType<ObservationQueries['revision']>>
>;

/** A server owns its cache. Trace streams and live execution status never enter it. */
export class ExperimentAnalysis {
  private readonly pending = new Map<string, Promise<Analysis>>();
  private readonly cache = new Map<
    string,
    { revision: Revision; data: Analysis }
  >();
  // Incremental snapshots keep unchanged summary objects. A restored journal gets fresh keys.
  private readonly items = new WeakMap<
    MeasurementSummary,
    Promise<MetricRecord[]>
  >();
  constructor(private readonly source: ObservationQueries) {}
  private itemRows(
    id: string,
    row: MeasurementSummary,
  ): Promise<MetricRecord[]> {
    const prior = this.items.get(row);
    if (prior) return prior;
    const pending = this.source
      .itemMetrics(id, row.ref)
      .catch((error: unknown) => {
        this.items.delete(row);
        throw error;
      });
    this.items.set(row, pending);
    return pending;
  }
  async view(
    id: string,
    view: DashboardView,
    filters: ViewFilters,
  ): Promise<ViewPage> {
    const data = await this.read(id, view === 'overview');
    const page = projectView(data, view, filters);
    // Generic result pages only need task labels for delivered scores. A detail link needs one.
    if (!page.isHarness && (view === 'results' || filters.measurement)) {
      const needed = new Set(
        filters.measurement
          ? [filters.measurement]
          : page.delivery.measurementRefs,
      );
      const byRef = new Map(page.measurements.map((row) => [row.ref, row]));
      for (const entry of page.evaluationNames) {
        if (!needed.has(entry.ref)) continue;
        const row = byRef.get(entry.ref);
        if (!row) continue;
        try {
          entry.task =
            taskLabels(await this.itemRows(id, row)).get(row.ref) ?? null;
        } catch {
          page.warning = metricWarning(page.warning);
        }
      }
    }
    return page;
  }
  async read(id: string, chart: boolean): Promise<Analysis> {
    const key = id + (chart ? '/chart' : '/records');
    const current = this.pending.get(key);
    if (current) return current;
    const job = this.refresh(id, chart);
    this.pending.set(key, job);
    try {
      return await job;
    } finally {
      this.pending.delete(key);
    }
  }
  private async refresh(id: string, chart: boolean): Promise<Analysis> {
    for (let pass = 0; ; pass++) {
      const revision = await this.source.revision(id);
      const prior = this.cache.get(id);
      const previous =
        revision && prior && revision.generation === prior.revision.generation
          ? prior
          : undefined;
      if (
        previous &&
        previous.data.records.seq === revision?.seq &&
        (!chart || previous.data.metrics)
      ) {
        this.cache.delete(id);
        this.cache.set(id, previous);
        return previous.data;
      }
      const records = await loadRecords(
        this.source,
        id,
        previous?.data.records,
      );
      // A budget-only commit advances the cursor without invalidating evidence or labels.
      if (
        previous &&
        revision &&
        records.seq === revision.seq &&
        previous.revision.experiment === revision.experiment &&
        previous.data.records.measurements === records.measurements &&
        previous.data.records.calls === records.calls &&
        previous.data.records.candidates === records.candidates &&
        (!chart || previous.data.metrics)
      ) {
        const data = { ...previous.data, records };
        this.cache.set(id, { revision, data });
        return data;
      }
      const recipe = await this.source.configuration(id);
      const policy =
        recipe && typeof recipe === 'object' && !Array.isArray(recipe)
          ? recipe.policy
          : null;
      const ref =
        policy && typeof policy === 'object' && !Array.isArray(policy)
          ? (policy.id ?? policy.ref)
          : null;
      const comparison = comparisonFromRecipe(recipe);
      let metrics: MetricRecord[] | undefined;
      let details: ExperimentDetails | undefined;
      let warning: string | undefined;
      let delivery = finalResults([], []);
      try {
        const saved = await this.source.savedResult(id);
        details = saved.details;
        delivery = finalResults(
          details.resultReferences,
          records.measurements.items,
          saved.output,
          recipeDelivery(recipe),
        );
      } catch {
        warning =
          'The recorded result is unavailable. Delivery cannot be confirmed.';
      }
      if (
        previous?.data.metrics &&
        previous.data.records.measurements === records.measurements
      ) {
        metrics = previous.data.metrics;
      } else if (chart || comparison) {
        metrics = [];
        for (const measurement of records.measurements.items) {
          if (measurement.metrics.length)
            metrics.push({ ...measurement, item: null });
          try {
            const rows = await this.itemRows(id, measurement);
            for (const row of rows) metrics.push(row);
          } catch {
            warning = metricWarning(warning);
          }
        }
      }
      const labels = buildRoundLabels(
        records.candidates.items,
        records.calls.items,
        records.measurements.items,
        metrics,
        comparison,
      );
      const data: Analysis = {
        records,
        labels,
        policyRef: typeof ref === 'string' ? ref : null,
        details,
        delivery,
        metrics,
        warning,
      };
      if (!revision) return data;
      const end = await this.source.revision(id);
      if (
        end?.generation !== revision.generation ||
        end.seq !== (records.seq ?? revision.seq)
      ) {
        if (pass === 0) continue;
        const message =
          'The experiment changed during this read. Refresh to see the latest result.';
        if (
          previous &&
          previous.revision.generation === end?.generation &&
          (!chart || previous.data.metrics)
        ) {
          return { ...previous.data, warning: message };
        }
        // With no stable prior snapshot, retain only evidence from the captured record range.
        return {
          ...data,
          details: undefined,
          delivery: finalResults([], []),
          warning: [warning, message].filter(Boolean).join(' '),
        };
      }
      if (records.seq === null || warning) return data;
      const last = this.cache.get(id);
      if (
        !last ||
        last.revision.generation !== end.generation ||
        end.seq > last.revision.seq ||
        !last.data.metrics
      ) {
        this.cache.delete(id);
        this.cache.set(id, { revision: end, data });
        if (this.cache.size > 8)
          this.cache.delete(this.cache.keys().next().value!);
      }
      return data;
    }
  }
}
