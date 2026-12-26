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

import { object } from '../../shared/json.js';
import type { RequestTiming } from '../../contracts/aisbench-observation.js';

// AISBench embeds JSON trace data as the second Plotly argument. Read only the
// array literal, never render the document or execute its scripts.
function traces(html: string): unknown[] {
  const call = /\bPlotly\.newPlot\(\s*"[^"]+"\s*,\s*(?=\[)/.exec(html);
  if (!call) throw new Error('Missing timeline');
  const start = call.index + call[0].length;
  let depth = 0;
  let quoted = false;
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (quoted && char === '\\') i++;
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === '[') depth++;
    else if (!quoted && char === ']' && --depth === 0)
      return JSON.parse(html.slice(start, i + 1));
  }
  throw new Error('Incomplete timeline');
}

function coordinates(raw: unknown): (number | null)[] {
  if (
    Array.isArray(raw) &&
    raw.every((n) => n === null || typeof n === 'number')
  )
    return raw;
  const { dtype, bdata } = object(raw);
  if ((dtype !== 'f4' && dtype !== 'f8') || typeof bdata !== 'string')
    throw new Error('Unsupported timeline coordinates');
  const bytes = Buffer.from(bdata, 'base64');
  const size = dtype === 'f4' ? 4 : 8;
  if (bytes.length % size) throw new Error('Incomplete coordinates');
  return Array.from({ length: bytes.length / size }, (_, i) => {
    const value =
      size === 4 ? bytes.readFloatLE(i * size) : bytes.readDoubleLE(i * size);
    return Number.isNaN(value) ? null : value;
  });
}

function segments(raw: unknown): Map<number, [number, number]> {
  const trace = object(raw);
  const x = coordinates(trace.x);
  const y = coordinates(trace.y);
  if (x.length !== y.length || x.length % 3)
    throw new Error('Invalid trace length');
  const result = new Map<number, [number, number]>();
  for (let i = 0; i < x.length; i += 3) {
    const index = y[i],
      start = x[i],
      end = x[i + 1];
    if (
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      y[i + 1] !== index ||
      y[i + 2] !== null ||
      x[i + 2] !== null ||
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end < start ||
      result.has(index)
    )
      throw new Error('Invalid timeline segment');
    result.set(index, [start, end]);
  }
  return result;
}

export function requestTimings(html: string): RequestTiming[] {
  const lines = traces(html)
    .map((value) => object(value))
    .filter(
      (t) =>
        (t.type === 'scatter' || t.type === 'scattergl') &&
        t.mode === 'lines' &&
        t.xaxis === 'x' &&
        t.yaxis === 'y',
    );
  const first = lines.find(
    (t) =>
      Array.isArray(t.hovertext) &&
      t.hovertext.some(
        (s) =>
          typeof s === 'string' &&
          s.includes('TTFT(s)') &&
          s.includes('Decode(s)'),
      ),
  );
  const other = lines.filter((t) => t !== first);
  if (!first || other.length !== 1) throw new Error('Unknown timeline format');
  const waiting = segments(first);
  const decoding = segments(other[0]);
  if (waiting.size !== decoding.size)
    throw new Error('Incomplete request phases');
  return [...waiting].map(([index, [start, firstToken]]) => {
    const decode = decoding.get(index);
    if (!decode || decode[0] !== firstToken)
      throw new Error('Request phases do not join');
    return { index, start, firstToken, end: decode[1] };
  });
}
