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
export interface AisbenchObservation {
  measurementRef: string;
  workload: string;
  report: string;
  totals: Record<string, string>;
  distribution: NativeDataTable;
  requests: NativeDataTable;
  timings: RequestTiming[];
  engine: NativeDataTable;
  samples: NativeDataTable;
  engineStatus: string;
  notes: string[];
}
