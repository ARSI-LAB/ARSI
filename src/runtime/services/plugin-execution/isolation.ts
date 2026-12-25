import type { IsolationRequest } from '../../../contracts/plugin-evolution.js';
export type IsolationReport = {
  backend: string;
  version: string;
  supported: string[];
  effective: string[];
  configuration: string;
};
export function requireIsolation(
  request: IsolationRequest,
  report: IsolationReport,
): void {
  const required = new Set(request.minimumIsolation);
  if (request.trust === 'untrusted')
    for (const guarantee of [
      'separateProcess',
      'hostileCode',
      'filesystem',
      'network',
      'processContainment',
      'resourceLimits',
      'secretIsolation',
    ])
      required.add(guarantee);
  const missing = [...required].filter(
    (k) => !report.supported.includes(k) || !report.effective.includes(k),
  );
  if (
    !report.configuration ||
    !report.backend ||
    !report.version ||
    missing.length
  )
    throw new Error(
      'pluginRuntime.execution.minimumIsolation: insufficient isolation ' +
        missing.join(', '),
    );
}
export function processIsolation(): IsolationReport {
  return {
    backend: 'in-process',
    version: process.versions.node,
    supported: [],
    effective: [],
    configuration: 'runtime-shared-process-v1',
  };
}
