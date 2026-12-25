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

/** Read-only projection of the collected AISBench files for one workload. */
export interface NativeDataTable {
  columns: string[];
  rows: string[][];
}
/** Seconds relative to the beginning of the AISBench plot. Index is plot-local. */
export interface RequestTiming {
  index: number;
  start: number;
  firstToken: number;
  end: number;
}
export type AisbenchSection = 'summary' | 'requests' | 'engine';
export interface AisbenchObservation {
  source?: 'archive' | 'local';
  hasEngine?: boolean;
  measurementRef: string;
  workload: string;
  report: string;
  reportId?: string;
  totals: Record<string, string>;
  distribution: NativeDataTable;
  requests: NativeDataTable;
  timings: RequestTiming[];
  engine: NativeDataTable;
  samples: NativeDataTable;
  engineStatus: string;
  notes: string[];
}
