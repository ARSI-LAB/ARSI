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

import { readFile, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export function inDiffHunk(ranges, side, line) {
  return ranges?.[side]?.some(([first, last]) => line >= first && line <= last);
}

export function countFindingsByCategory(findings) {
  const counts = { functional: 0, usability: 0 };
  for (const finding of findings) counts[finding.category]++;
  return counts;
}

// Validate the flat object schemas advertised by these tools without a runtime dependency.
function validateArguments(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args))
    throw new Error('Expected an arguments object');
  for (const field of schema.required) {
    if (!Object.hasOwn(args, field)) throw new Error('Missing ' + field);
  }
  for (const [field, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, field))
      throw new Error('Unexpected field ' + field);
    const rule = schema.properties[field];
    if (rule.type === 'integer') {
      if (!Number.isInteger(value) || value < rule.minimum)
        throw new Error(
          field + ' must be an integer of at least ' + rule.minimum,
        );
      continue;
    }
    if (typeof value !== 'string') throw new Error(field + ' must be a string');
    const length = [...value].length;
    if (length < (rule.minLength ?? 0))
      throw new Error(field + ' must not be empty');
    if (length > (rule.maxLength ?? Infinity))
      throw new Error(
        field + ' must be at most ' + rule.maxLength + ' characters',
      );
    if (rule.enum && !rule.enum.includes(value))
      throw new Error(field + ' must be one of ' + rule.enum.join(', '));
    if (rule.pattern && !new RegExp(rule.pattern, 'u').test(value))
      throw new Error(
        rule.pattern === '\\S'
          ? field + ' must contain non-whitespace text'
          : field + ' must match ' + rule.pattern,
      );
  }
}

function submission(
  { anchors, open, schema, changedLines, findingLimit },
  statePath,
  stagingPath,
) {
  if (!Number.isSafeInteger(findingLimit) || findingLimit < 1)
    throw new Error('Expected a positive finding limit');
  const diff = new Map(anchors);
  const allowedThreads = new Set(open);
  const findings = new Map();
  const threads = new Map();
  let finished = false;
  const findingInput = schema.properties.findings.items;
  const definitions = [
    {
      name: 'report_finding',
      description: `Add one finding to the draft. The full PR diff adds and deletes ${changedLines} text lines. Each category allows up to ${findingLimit} findings. An Important finding must use an exact file, side and line inside a hunk of the full PR diff. Correct any validation error and retry.`,
      inputSchema: findingInput,
      run(finding) {
        if (findings.has(finding.finding_id))
          throw new Error(
            'Duplicate finding_id. Retract the current draft before replacing it.',
          );
        const ranges = diff.get(finding.file);
        if (!ranges)
          throw new Error('file must match an exact path in the full PR diff');
        if (
          finding.severity === 'Important' &&
          !inDiffHunk(ranges, finding.side, finding.line)
        )
          throw new Error(
            'line ' +
              finding.line +
              ' is outside the ' +
              finding.side +
              ' diff hunks for ' +
              finding.file,
          );
        const counts = countFindingsByCategory(findings.values());
        if (counts[finding.category] >= findingLimit)
          throw new Error(
            `The ${finding.category} category is full (functional=${counts.functional}, usability=${counts.usability}, limit=${findingLimit} per category). Use retract_finding to remove a lower-priority draft in the same category before retrying.`,
          );
        findings.set(finding.finding_id, finding);
        return 'Finding recorded.';
      },
    },
    {
      name: 'retract_finding',
      description: 'Remove a draft by finding_id before finalizing the review.',
      inputSchema: {
        type: 'object',
        properties: { finding_id: findingInput.properties.finding_id },
        required: ['finding_id'],
        additionalProperties: false,
      },
      run({ finding_id }) {
        if (!findings.delete(finding_id))
          throw new Error('Unknown draft finding_id');
        return 'Finding retracted.';
      },
    },
    {
      name: 'dispose_open_thread',
      description:
        "Review one supplied open AI thread against the source and the author's rationale. Calling again for the same thread_id replaces its draft disposition.",
      inputSchema: schema.properties.threads.items,
      run(action) {
        if (!allowedThreads.has(action.thread_id))
          throw new Error(
            'thread_id is not an open AI thread supplied for this review',
          );
        threads.set(action.thread_id, action);
        return 'Thread disposition recorded.';
      },
    },
    {
      name: 'finish_review',
      description:
        'Finalize and seal the local draft, including a clean review. Every supplied open AI thread must have a disposition. Submit any missing dispositions before retrying.',
      inputSchema: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      },
      async run() {
        if (finished) return 'Review already finalized.';
        const missing = [...allowedThreads].filter((id) => !threads.has(id));
        if (missing.length)
          throw new Error(
            'Missing dispositions for thread_id: ' + missing.join(', '),
          );
        const result = {
          findings: [...findings.values()],
          threads: [...threads.values()],
        };
        // A retry replaces any partial staging file before publishing the result.
        await writeFile(stagingPath, JSON.stringify(result), { mode: 0o600 });
        await rename(stagingPath, statePath);
        finished = true;
        return 'Review finalized.';
      },
    },
  ];
  return {
    tools: definitions.map(({ run, ...tool }) => tool),
    async call({ name, arguments: args = {} }) {
      const tool = definitions.find((entry) => entry.name === name);
      if (!tool) throw new Error('Unknown review submission tool');
      if (finished && name !== 'finish_review')
        throw new Error('Review already finalized');
      validateArguments(tool.inputSchema, args);
      return tool.run(args);
    },
  };
}

async function serve(contextPath, statePath, stagingPath) {
  if (
    ![contextPath, statePath, stagingPath].every(
      (path) => path && isAbsolute(path),
    )
  )
    throw new Error(
      'Expected absolute context, state and staging paths from the host',
    );
  const review = submission(
    JSON.parse(await readFile(contextPath, 'utf8')),
    statePath,
    stagingPath,
  );
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const reply = (id, payload) =>
    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n',
    );
  for await (const line of lines) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      reply(null, { error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      reply(null, { error: { code: -32600, message: 'Invalid request' } });
      continue;
    }
    const { id, method, params } = request;
    if (id === undefined) continue;
    switch (method) {
      case 'initialize': {
        const version = params?.protocolVersion;
        reply(id, {
          result: {
            protocolVersion: versions.includes(version) ? version : versions[0],
            capabilities: { tools: {} },
            serverInfo: { name: 'review-submission', version: '1.0.0' },
          },
        });
        break;
      }
      case 'ping':
        reply(id, { result: {} });
        break;
      case 'tools/list':
        reply(id, { result: { tools: review.tools } });
        break;
      case 'tools/call': {
        let result;
        try {
          const text = await review.call(params ?? {});
          result = { content: [{ type: 'text', text }], isError: false };
        } catch (error) {
          const text = error.message;
          result = { content: [{ type: 'text', text }], isError: true };
        }
        reply(id, { result });
        break;
      }
      default:
        reply(id, { error: { code: -32601, message: 'Method not found' } });
    }
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
)
  await serve(process.argv[2], process.argv[3], process.argv[4]);
