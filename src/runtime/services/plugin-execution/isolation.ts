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
  const required = new Set(['separateProcess', ...request.minimumIsolation]);
  if (request.trust === 'untrusted')
    for (const guarantee of [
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
    backend: 'node-ipc',
    version: process.versions.node,
    supported: ['separateProcess'],
    effective: ['separateProcess'],
    configuration: 'minimal-env-v1',
  };
}
