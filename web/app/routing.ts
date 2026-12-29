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

import type { DashboardView } from '../../src/contracts/dashboard.js';

export const experimentViews = [
  'overview',
  'calls',
  'candidates',
  'measurements',
  'evolution',
  'watchdog',
  'policy',
  'recipe',
  'results',
] as const;
export interface RouteSelection {
  topic?: string;
  library?: string;
  candidateCell?: string;
  evolution?: string;
  revision?: string;
  diffFile?: string;
  point?: string;
  content?: string;
  display?: string;
  stage?: string;
  session?: string;
  components?: string;
  call?: string;
  attempt?: string;
  measurement?: string;
  file?: string;
  directory?: string;
  search?: string;
  policy?: string;
  status?: string;
  offset?: number;
  fileSearch?: string;
  scope?: string;
  metric?: string;
  condition?: string;
  statistic?: string;
  chartOffset?: number;
}
export interface RouteState extends RouteSelection {
  id: string | null;
  view: (typeof experimentViews)[number] | 'memory';
  candidate?: string;
  artifact?: string;
}
const textKeys = [
  'topic',
  'library',
  'candidateCell',
  'evolution',
  'revision',
  'diffFile',
  'point',
  'content',
  'display',
  'stage',
  'session',
  'components',
  'call',
  'attempt',
  'measurement',
  'file',
  'directory',
  'search',
  'policy',
  'status',
  'fileSearch',
  'scope',
  'metric',
  'condition',
  'statistic',
] as const;
export function route(
  id: string | null,
  view = 'overview',
  candidate?: string,
  artifact?: string,
  selection: RouteSelection = {},
): string {
  const params = new URLSearchParams({
    ...(id ? { experiment: id, view } : view === 'memory' ? { view } : {}),
    ...(candidate ? { candidate } : {}),
    ...(artifact ? { artifact } : {}),
  });
  for (const key of textKeys)
    if (selection[key]) params.set(key, selection[key]);
  for (const key of ['offset', 'chartOffset'] as const) {
    const value = selection[key];
    if (value !== undefined && Number.isSafeInteger(value) && value > 0)
      params.set(key, String(value));
  }
  return '#' + params.toString();
}
export function parseRoute(hash: string): RouteState {
  const params = new URLSearchParams(hash.slice(1));
  const view = params.get('view');
  const state: RouteState = {
    id: params.get('experiment'),
    view:
      !params.get('experiment') && view === 'memory'
        ? 'memory'
        : view === 'configuration'
          ? 'recipe'
          : (experimentViews.find((item) => item === view) ?? 'overview'),
    candidate: params.get('candidate') ?? undefined,
    artifact: params.get('artifact') ?? undefined,
  };
  for (const key of textKeys) {
    const value = params.get(key);
    if (value) state[key] = value;
  }
  for (const key of ['offset', 'chartOffset'] as const) {
    const raw = params.get(key);
    if (raw && /^\d+$/.test(raw)) {
      const value = Number(raw);
      if (Number.isSafeInteger(value)) state[key] = value;
    }
  }
  return state;
}

/** A navigation can reach a still-mounted view before its replacement is ready. */
export function viewRequest(
  id: string,
  view: DashboardView,
  route: RouteState,
): { key: string; path: string } | null {
  if (route.id !== id || route.view !== view) return null;
  const query = new URLSearchParams();
  for (const key of [
    'offset',
    'call',
    'candidate',
    'search',
    'session',
    'stage',
    'components',
    'status',
  ] as const) {
    const value = route[key];
    if (value !== undefined) query.set(key, String(value));
  }
  return {
    path: `/${encodeURIComponent(id)}/views/${view}?${query}`,
    // Filters change the loader while the form and keyboard focus stay mounted.
    key: JSON.stringify([id, view, route.call, route.candidate]),
  };
}
