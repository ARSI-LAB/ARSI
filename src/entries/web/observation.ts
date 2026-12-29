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

import {
  dashboardViews,
  type DashboardView,
  type ViewFilters,
} from '../../contracts/dashboard.js';
import { ExperimentAnalysis } from './analysis/experiment.js';
import type { AisbenchSection } from '../../contracts/aisbench-observation.js';
import {
  callSummaryPageLimit,
  callTracePageLimit,
} from '../../shared/observation/pagination.js';
import type { FastifyInstance } from 'fastify';
import type { ObservationQueries } from '../../runtime/services/observation.js';

/** Additive, GET-only routes. Existing control endpoints retain their contracts. */
export function registerObservationRoutes(
  app: FastifyInstance,
  queries: ObservationQueries,
  tracerUrl?: string,
): void {
  app.get('/api/observation/source', () => ({
    ...queries.source(),
    ...(tracerUrl ? { tracerUrl } : {}),
  }));
  const id = {
    type: 'string',
    pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
    maxLength: 256,
  };
  const pagination = {
    type: 'object',
    properties: {
      offset: { type: 'integer', minimum: 0, default: 0 },
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    },
    additionalProperties: false,
  };
  const params = {
    type: 'object',
    properties: { id },
    required: ['id'],
    additionalProperties: false,
  };
  const analysis = new ExperimentAnalysis(queries);
  const filter = { type: 'string', maxLength: 512 };
  app.get<{
    Params: { id: string; view: DashboardView };
    Querystring: ViewFilters;
  }>(
    '/api/observation/experiments/:id/views/:view',
    {
      schema: {
        params: {
          ...params,
          properties: { id, view: { type: 'string', enum: dashboardViews } },
          required: ['id', 'view'],
        },
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            offset: pagination.properties.offset,
            search: filter,
            session: filter,
            stage: filter,
            status: filter,
            call: filter,
            candidate: filter,
            measurement: filter,
            components: { type: 'string', maxLength: 4096 },
          },
        },
      },
    },
    async ({ params: { id, view }, query }) => analysis.view(id, view, query),
  );
  type Window = { offset?: number; limit?: number };
  app.get<{ Querystring: Window & { policy?: string; search?: string } }>(
    '/api/observation/experiments',
    {
      schema: {
        querystring: {
          ...pagination,
          properties: {
            ...pagination.properties,
            policy: { type: 'string', minLength: 1, maxLength: 256 },
            search: { type: 'string', maxLength: 512 },
          },
        },
      },
    },
    (request) =>
      queries.experiments(
        request.query.offset,
        request.query.limit,
        request.query.policy,
        request.query.search,
      ),
  );
  app.get<{ Params: { id: string } }>(
    '/api/observation/experiments/:id',
    { schema: { params } },
    (request) => queries.overview(request.params.id),
  );
  app.get<{ Params: { id: string } }>(
    '/api/observation/experiments/:id/configuration',
    { schema: { params } },
    (request) => queries.configurationPreview(request.params.id),
  );
  app.get<{ Params: { id: string } }>(
    '/api/observation/experiments/:id/details',
    { schema: { params } },
    (request) => queries.details(request.params.id),
  );
  app.get<{ Params: { id: string }; Querystring: { revision?: string } }>(
    '/api/observation/experiments/:id/policy-structure',
    {
      schema: {
        params,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            revision: { type: 'string', minLength: 1, maxLength: 200 },
          },
        },
      },
    },
    (request) =>
      queries.policyStructure(request.params.id, request.query.revision),
  );
  app.get<{
    Params: { id: string; ref: string };
    Querystring: Window & { path?: string };
  }>(
    '/api/observation/experiments/:id/artifacts/:ref',
    {
      schema: {
        params: {
          ...params,
          properties: {
            id,
            ref: { type: 'string', pattern: '^artifact:[a-f0-9]{64}$' },
          },
          required: ['id', 'ref'],
        },
        querystring: {
          ...pagination,
          properties: {
            ...pagination.properties,
            path: { type: 'string', minLength: 1, maxLength: 4096 },
          },
        },
      },
    },
    (request) =>
      queries.artifact(
        request.params.id,
        request.params.ref,
        request.query.path,
        request.query.offset,
        request.query.limit,
      ),
  );
  app.get<{
    Params: { id: string };
    Querystring: {
      measurement: string;
      section?: AisbenchSection;
      workload?: string;
      report?: string;
    };
  }>(
    '/api/observation/experiments/:id/aisbench',
    {
      schema: {
        params,
        querystring: {
          type: 'object',
          properties: {
            measurement: id,
            section: { enum: ['summary', 'requests', 'engine'] },
            workload: { type: 'string', pattern: '^c[0-9]+$', maxLength: 32 },
            report: {
              type: 'string',
              pattern: '^[a-f0-9]{64}$',
              maxLength: 64,
            },
          },
          allOf: [
            {
              if: {
                required: ['section'],
                properties: { section: { enum: ['requests', 'engine'] } },
              },
              then: { required: ['workload'], properties: { workload: {} } },
            },
            {
              if: {
                required: ['section'],
                properties: { section: { const: 'requests' } },
              },
              then: { required: ['report'], properties: { report: {} } },
            },
          ],
          required: ['measurement'],
          additionalProperties: false,
        },
      },
    },
    ({ params, query }) =>
      queries.aisbench(
        params.id,
        query.measurement,
        query.section,
        query.workload,
        query.report,
      ),
  );
  const recordPage = {
    type: 'object',
    additionalProperties: false,
    properties: {
      offset: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
      seq: { type: 'integer', minimum: 0 },
    },
  };
  type RecordPage = Window & { seq?: number };
  app.get<{ Params: { id: string }; Querystring: RecordPage }>(
    '/api/observation/experiments/:id/snapshot',
    { schema: { params, querystring: recordPage } },
    ({ params, query }) =>
      queries.snapshot(params.id, query.offset, query.limit, query.seq),
  );
  app.get<{
    Params: { id: string };
    Querystring: RecordPage & { after: number };
  }>(
    '/api/observation/experiments/:id/changes',
    {
      schema: {
        params,
        querystring: {
          ...recordPage,
          required: ['after'],
          properties: {
            ...recordPage.properties,
            after: { type: 'integer', minimum: 0 },
          },
        },
      },
    },
    ({ params, query }) =>
      queries.changes(
        params.id,
        query.after,
        query.offset,
        query.limit,
        query.seq,
      ),
  );
  const callPagination = {
    ...pagination,
    properties: {
      ...pagination.properties,
      limit: { ...pagination.properties.limit, maximum: callSummaryPageLimit },
    },
  };
  for (const resource of ['calls', 'candidates'] as const) {
    app.get<{ Params: { id: string }; Querystring: Window }>(
      `/api/observation/experiments/:id/${resource}`,
      {
        schema: {
          params,
          querystring: resource === 'calls' ? callPagination : pagination,
        },
      },
      (request) =>
        queries[resource](
          request.params.id,
          request.query.offset,
          request.query.limit,
        ),
    );
  }
  app.get<{ Params: { id: string }; Querystring: Window }>(
    '/api/observation/experiments/:id/metric-observations',
    { schema: { params, querystring: pagination } },
    (request) =>
      queries.metricRecords(
        request.params.id,
        request.query.offset,
        request.query.limit,
      ),
  );
  app.get<{
    Params: { id: string };
    Querystring: Window & { candidate?: string };
  }>(
    '/api/observation/experiments/:id/measurements',
    {
      schema: {
        params,
        querystring: {
          ...pagination,
          properties: { ...pagination.properties, candidate: id },
        },
      },
    },
    (request) =>
      queries.measurements(
        request.params.id,
        request.query.offset,
        request.query.limit,
        request.query.candidate,
      ),
  );
  const measurementParams = {
    ...params,
    properties: { id, ref: id },
    required: ['id', 'ref'],
  };
  app.get<{ Params: { id: string; ref: string } }>(
    '/api/observation/experiments/:id/measurements/:ref',
    { schema: { params: measurementParams } },
    ({ params }) => queries.measurement(params.id, params.ref),
  );
  app.get<{ Params: { id: string; ref: string }; Querystring: Window }>(
    '/api/observation/experiments/:id/measurements/:ref/items',
    { schema: { params: measurementParams, querystring: pagination } },
    ({ params, query }) =>
      queries.metricRecords(params.id, query.offset, query.limit, params.ref),
  );
  type CallParams = { id: string; callId: string; attemptId?: string };
  const callRoute = '/api/observation/experiments/:id/calls/:callId';
  const callParams = {
    ...params,
    properties: { id, callId: id },
    required: ['id', 'callId'],
  };
  app.get<{ Params: CallParams }>(
    callRoute + '/attempts',
    { schema: { params: callParams } },
    ({ params: p }) => queries.attempts(p.id, p.callId),
  );
  for (const suffix of ['', '/attempts/:attemptId']) {
    const path = callRoute + suffix;
    const selection = suffix
      ? {
          ...callParams,
          properties: { ...callParams.properties, attemptId: id },
          required: [...callParams.required, 'attemptId'],
        }
      : callParams;
    app.get<{ Params: CallParams }>(
      path,
      { schema: { params: selection } },
      ({ params: p }) => queries.callDetail(p.id, p.callId, p.attemptId),
    );
    app.get<{ Params: CallParams; Querystring: { runId?: string } }>(
      path + '/instructions',
      {
        schema: {
          params: selection,
          querystring: {
            type: 'object',
            properties: {
              runId: { type: 'string', minLength: 1, maxLength: 256 },
            },
            additionalProperties: false,
          },
        },
      },
      ({ params: p, query }) =>
        queries.callInstructions(p.id, p.callId, query.runId, p.attemptId),
    );
    app.get<{ Params: CallParams; Querystring: Window }>(
      path + '/trace',
      {
        schema: {
          params: selection,
          querystring: {
            ...pagination,
            properties: {
              ...pagination.properties,
              limit: {
                ...pagination.properties.limit,
                maximum: callTracePageLimit,
              },
            },
          },
        },
      },
      ({ params: p, query }) =>
        queries.callTrace(
          p.id,
          p.callId,
          query.offset,
          query.limit,
          p.attemptId,
        ),
    );
    app.get<{ Params: CallParams & { ref: string } }>(
      path + '/agent/payloads/:ref',
      {
        schema: {
          params: {
            ...selection,
            properties: {
              ...selection.properties,
              ref: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            },
            required: [...selection.required, 'ref'],
          },
        },
      },
      async ({ params: p }, reply) =>
        reply
          .type('application/json')
          .send(await queries.agentPayload(p.id, p.callId, p.ref, p.attemptId)),
    );
  }
}
