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

import { MemoryConflict } from '../../runtime/services/experience-edits.js';
import type { FastifyInstance } from 'fastify';
import type { MemoryQuery } from '../../contracts/models/experience.js';
import {
  browseLibrary,
  editLibrary,
  libraryMaterial,
} from '../../runtime/services/experience-library.js';

/** Only the server selects the data directory, including for offline viewing. */
export function registerMemoryRoutes(
  app: FastifyInstance,
  directory: string,
  publicReadOnly: boolean,
): void {
  app.get<{ Querystring: MemoryQuery }>(
    '/api/memory',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            library: { type: 'string', minLength: 1, maxLength: 255 },
            q: { type: 'string', maxLength: 512 },
            selected: { type: 'string', minLength: 1, maxLength: 256 },
            offset: {
              type: 'integer',
              minimum: 0,
              maximum: Number.MAX_SAFE_INTEGER,
            },
          },
        },
      },
    },
    async ({ query }, reply) => {
      reply.header('Cache-Control', 'no-store');
      return browseLibrary(directory, query, !publicReadOnly);
    },
  );
  // The public server's global hook rejects all mutations, even malformed requests.
  if (!publicReadOnly) {
    app.get<{
      Params: { ref: string };
      Querystring: { library?: string; candidateId?: string; path?: string };
    }>('/api/memory/materials/:ref', async ({ params, query }, reply) => {
      reply.header('Cache-Control', 'no-store');
      return libraryMaterial(directory, query.library, params.ref, query);
    });
    app.post('/api/memory', async ({ body }, reply) => {
      try {
        return editLibrary(directory, body);
      } catch (error) {
        if (error instanceof MemoryConflict)
          return reply
            .code(409)
            .send({ error: error.message, existingId: error.existingId });
        throw error;
      }
    });
  }
}
