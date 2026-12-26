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

/** Bound UTF-8 text without splitting a character; every omission is explicit. */
export function excerpt(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const take = (value: string, budget: number): string => {
    let result = '';
    let bytes = 0;
    for (const char of value) {
      bytes += Buffer.byteLength(char);
      if (bytes > budget) break;
      result += char;
    }
    return result;
  };
  const half = Math.max(0, Math.floor((maxBytes - 100) / 2));
  return (
    take(text, half) +
    '\n[... middle omitted; consult supplied supplementary evidence when available ...]\n' +
    Array.from(take(Array.from(text).reverse().join(''), half))
      .reverse()
      .join('')
  );
}
