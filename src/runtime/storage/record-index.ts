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

type Collection = 'calls' | 'candidates' | 'measurements';

interface Row {
  collection: Collection;
  ref: string;
  created: number;
  changed: number;
}

/** One slot per identity. Updates never shift offsets held by other readers.
 * Later writes may refresh a row on a subsequent page. Its newer sequence
 * also guarantees redelivery on the next poll from the first page's cursor. */
export class RecordIndex {
  private readonly rows: Row[] = [];
  private readonly identities = new Map<string, Row>();
  private lastChange = 0;

  touch(collection: Collection, ref: string, seq: number): void {
    this.lastChange = seq;
    const key = collection + '/' + ref;
    const row = this.identities.get(key);
    if (row) row.changed = seq;
    else {
      const entry = { collection, ref, created: seq, changed: seq };
      this.identities.set(key, entry);
      this.rows.push(entry);
    }
  }

  page(
    committed: number,
    after: number,
    offset: number,
    limit: number,
    seq = committed,
  ): {
    seq: number;
    nextOffset: number | null;
    calls: string[];
    candidates: string[];
    measurements: string[];
  } {
    if (
      ![after, offset, limit, seq].every(Number.isSafeInteger) ||
      after < 0 ||
      after > seq ||
      seq > committed ||
      offset < 0 ||
      offset > this.rows.length ||
      limit < 1 ||
      limit > 500
    )
      throw new Error('Invalid experiment records cursor');
    const selected: Record<Collection, string[]> = {
      calls: [],
      candidates: [],
      measurements: [],
    };
    if (after < this.lastChange) {
      for (let i = offset; i < this.rows.length; i++) {
        const row = this.rows[i];
        if (row.created > seq) break;
        if (row.changed <= after) continue;
        if (limit-- === 0) return { ...selected, seq, nextOffset: i };
        selected[row.collection].push(row.ref);
      }
    }
    return { ...selected, seq, nextOffset: null };
  }
}
