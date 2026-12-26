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

import { ExperimentStore } from '../../runtime/storage/experiments.js';
import { ObservationQueries } from '../../runtime/services/observation.js';
import { registerEvolutionRoutes } from './evolution.js';
import { registerMemoryRoutes } from './memory.js';
import { registerObservationRoutes } from './observation.js';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Manager } from '../../runtime/manager/index.js';
import type { Registry } from '../../runtime/registry/index.js';
export interface ServerRuntime {
  manager: Pick<
    Manager,
    'list' | 'get' | 'cancel' | 'facts' | 'artifactsFor' | 'snapshots'
  > & { readonly directory?: string };
  registry: Pick<Registry, 'catalog'> & Partial<Pick<Registry, 'get'>>;
}
export async function createServer(
  source:
    | ServerRuntime
    | { directory: string; openRuntime: () => Promise<ServerRuntime> },
  {
    publicReadOnly = false,
    tracerUrl,
  }: { publicReadOnly?: boolean; tracerUrl?: string } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: 65536,
    logger: false,
    ajv: { customOptions: { removeAdditional: false } },
  });
  app.addHook('onRequest', async (request, reply) => {
    if (publicReadOnly) {
      if (request.method !== 'GET' && request.method !== 'HEAD')
        return reply
          .code(405)
          .header('Allow', 'GET, HEAD')
          .send({ error: 'Dashboard is read-only' });
      return;
    }
    const host = request.headers.host ?? 'localhost';
    let hostname: string;
    try {
      hostname = new URL(`http://${host}`).hostname;
    } catch {
      return reply.code(403).send({ error: 'Invalid host' });
    }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname))
      return reply.code(403).send({ error: 'Loopback host required' });
    const origin = request.headers.origin;
    if (
      (origin !== undefined && origin !== `http://${host}`) ||
      request.headers['sec-fetch-site'] === 'cross-site'
    )
      return reply.code(403).send({ error: 'Origin rejected' });
  });
  app.setErrorHandler((error, _request, reply) => {
    const failure = error as Error & { statusCode?: number; code?: string };
    reply
      .code(failure.statusCode ?? (failure.code === 'ENOENT' ? 404 : 400))
      // JSON syntax diagnostics may include unsanitized file contents.
      .send({
        error:
          failure instanceof SyntaxError
            ? 'Invalid JSON in the request or recorded data.'
            : failure.message,
      });
  });
  let opening: Promise<ServerRuntime> | undefined;
  const runtime = (): Promise<ServerRuntime> => {
    if ('manager' in source) return Promise.resolve(source);
    opening ??= source.openRuntime().catch((error) => {
      opening = undefined;
      throw error;
    });
    return opening;
  };
  // A CLI viewer needs only the exported experiment directory. Load plugins lazily for control operations.
  function viewer(): ObservationQueries {
    if ('manager' in source)
      return new ObservationQueries(
        source.manager.facts,
        source.manager.artifactsFor,
        source.manager.directory,
      );
    const files = new ExperimentStore(source.directory);
    return new ObservationQueries(
      files,
      (id) => files.forExperiment(id).artifacts,
      source.directory,
    );
  }
  const queries = viewer();
  registerObservationRoutes(
    app,
    queries,
    publicReadOnly ? undefined : tracerUrl,
  );
  registerEvolutionRoutes(
    app,
    async () => (await runtime()).manager,
    queries,
    publicReadOnly,
  );
  const directory =
    'manager' in source ? source.manager.directory : source.directory;
  if (directory) registerMemoryRoutes(app, directory, publicReadOnly);
  app.get('/api/catalog', async () => (await runtime()).registry.catalog());
  app.get('/api/experiments', async () => (await runtime()).manager.list());
  app.get<{ Params: { id: string } }>(
    '/api/experiments/:id',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' },
          },
          required: ['id'],
          additionalProperties: false,
        },
      },
    },
    async (request) => (await runtime()).manager.get(request.params.id),
  );
  app.post<{ Params: { id: string } }>(
    '/api/experiments/:id/cancel',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' },
          },
          required: ['id'],
          additionalProperties: false,
        },
      },
    },
    async (request) => {
      await (await runtime()).manager.cancel(request.params.id);
      return { id: request.params.id, cancellationRequested: true };
    },
  );
  const publicDirectory = fileURLToPath(new URL('./public/', import.meta.url));
  try {
    await access(publicDirectory);
    await app.register(fastifyStatic, { root: publicDirectory });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
    app.get('/', async (_request, reply) =>
      reply
        .type('text/plain')
        .send('RSI API is ready. Build the package to load the web interface.'),
    );
  }
  return app;
}
