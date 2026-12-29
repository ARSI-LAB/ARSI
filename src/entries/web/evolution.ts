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

import { validate } from '../../shared/schema.js';
import type { FastifyInstance } from 'fastify';
import type { Manager } from '../../runtime/manager/index.js';
import type { ObservationQueries } from '../../runtime/services/observation.js';

/** Verify experiment ownership before exposing a snapshot or mutating its destination. */
export function registerEvolutionRoutes(
  app: FastifyInstance,
  manager: () => Promise<Pick<Manager, 'snapshots'>>,
  queries: ObservationQueries,
  publicReadOnly = false,
): void {
  const identifier = {
    type: 'string',
    pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
    maxLength: 256,
  };
  const params = {
    type: 'object',
    properties: { id: identifier },
    required: ['id'],
    additionalProperties: false,
  };
  const snapshotParams = {
    ...params,
    properties: { id: identifier, ref: identifier },
    required: ['id', 'ref'],
  };
  const destination = {
    type: 'object',
    properties: { targetDir: { type: 'string', minLength: 1 } },
    additionalProperties: false,
  };
  const previewQuery = {
    ...destination,
    properties: {
      ...destination.properties,
      inspection: { type: 'integer', minimum: 0 },
    },
  };
  type Params = { id: string; ref: string };
  type Destination = { targetDir?: string };
  app.get<{ Params: { id: string } }>(
    '/api/observation/experiments/:id/adaptive',
    { schema: { params } },
    (request) => queries.adaptive(request.params.id),
  );
  for (const kind of ['revisions', 'memories'] as const) {
    app.get<{ Params: { id: string } }>(
      `/api/observation/experiments/:id/${kind}`,
      { schema: { params } },
      async (request) => {
        const rows = await queries.evolution(request.params.id, kind);
        return publicReadOnly
          ? rows.map((row) => ({ ...row, readOnly: true }))
          : rows;
      },
    );
    const snapshotKind = kind === 'memories' ? 'memory' : 'reflection';
    const assertOwnership = ({ id, ref }: Params) =>
      kind === 'memories'
        ? queries.assertMemory(id, ref)
        : queries.assertRevision(id, ref);
    app.get<{ Params: Params; Querystring: Destination }>(
      `/api/observation/experiments/:id/${kind}/:ref/application`,
      { schema: { params: snapshotParams, querystring: previewQuery } },
      async ({ params, query }) => {
        await assertOwnership(params);
        if (publicReadOnly)
          return {
            applicationAllowed: false,
            restrictions: [
              'Local file changes are unavailable on a public read-only dashboard.',
            ],
            changes: [],
          };
        return queries.applicationPreview(
          params.id,
          await (await manager()).snapshots(snapshotKind).show(params.ref, {
            to: query.targetDir,
            experimentId: params.id,
          }),
        );
      },
    );
    app.post<{ Params: Params; Body?: Destination }>(
      `/api/experiments/:id/${kind}/:ref/apply`,
      { schema: { params: snapshotParams } },
      async ({ params, body }) => {
        if (body !== undefined)
          validate(destination, body, 'application destination');
        await assertOwnership(params);
        const result = await (await manager())
          .snapshots(snapshotKind)
          .apply(params.ref, {
            to: body?.targetDir,
          });
        return { status: result.status };
      },
    );
  }
}
