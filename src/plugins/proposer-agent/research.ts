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

import { object, string } from '../../shared/json.js';
import type { AgentEditingConfig } from './schema.js';

// Only the owner can specify the service and public query. The model never
// chooses URLs and no search result is dereferenced or persisted as a file.
export async function researchNotes(
  research: AgentEditingConfig['research'],
  signal: AbortSignal,
) {
  if (!research) return [];
  const url = new URL(research.endpoint);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Expected an HTTPS search endpoint without credentials, query or fragment',
    );
  url.searchParams.set('q', research.query);
  const response = await fetch(url, {
    redirect: 'error',
    credentials: 'omit',
    headers: { accept: 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (
    !response.ok ||
    !response.body ||
    response.headers.has('content-disposition') ||
    !/^application\/json(?:;|$)/iu.test(
      response.headers.get('content-type') ?? '',
    )
  ) {
    await response.body?.cancel();
    throw new Error('Search service must return JSON snippets');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65536) throw new Error('Search response too large');
    chunks.push(chunk);
  }
  const { results } = object(
    JSON.parse(Buffer.concat(chunks).toString('utf8')),
  );
  if (!Array.isArray(results)) throw new Error('Expected search results');
  return results
    .slice(0, 5)
    .map((item) => string(object(item).snippet).slice(0, 600));
}
