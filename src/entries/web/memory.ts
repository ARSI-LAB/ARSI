import { MemoryConflict } from '../../runtime/services/experience-graph.js';
import type { FastifyInstance } from 'fastify';
import type { MemoryQuery } from '../../contracts/models/experience.js';
import {
  browseLibrary,
  editLibrary,
  libraryMaterial,
} from '../../runtime/services/experience-library.js';

/** The data directory comes exclusively from the running Manager. */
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
    app.get<{ Params: { ref: string }; Querystring: { library?: string } }>(
      '/api/memory/materials/:ref',
      async ({ params, query }, reply) => {
        reply.header('Cache-Control', 'no-store');
        return libraryMaterial(directory, query.library, params.ref);
      },
    );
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
