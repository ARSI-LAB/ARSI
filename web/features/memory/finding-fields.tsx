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

import React, { useRef, useState } from 'react';
import type { Finding } from '../../../src/contracts/models/experience.js';
import type { JsonValue } from '../../../src/contracts/json.js';
import { nonempty } from '../../../src/shared/experience.js';
import { Icon } from './icons';

function conditionType(value: JsonValue): string {
  if (typeof value === 'string') return 'Text';
  if (typeof value === 'number') return 'Number';
  if (typeof value === 'boolean') return 'Boolean';
  return 'JSON';
}

function conditionValue(name: string, value: string, type: string): JsonValue {
  if (type === 'Text') return value;
  if (type === 'Number') {
    if (value.trim() && Number.isFinite(Number(value))) return Number(value);
    throw new Error(`Enter a number for ${name}.`);
  }
  if (type === 'Boolean') {
    if (value === 'true' || value === 'false') return value === 'true';
    throw new Error(`Enter true or false for ${name}.`);
  }
  try {
    return JSON.parse(value, (_key, item: unknown) => {
      if (typeof item === 'number' && !Number.isFinite(item)) throw new Error();
      return item;
    });
  } catch {
    throw new Error(`Check the JSON value for ${name}.`);
  }
}

export function findingFromForm(form: FormData, original?: Finding): Finding {
  // A form normalizes line endings. Preserve original text on unrelated edits.
  const originalText = (field: 'finding' | 'advice', value: string): string => {
    const previous = original?.[field];
    return previous?.replace(/\r\n?/g, '\n') === value
      ? previous
      : value.trim();
  };
  const finding = originalText(
    'finding',
    nonempty(form.get('finding'), 'Finding'),
  );
  const advice = originalText('advice', String(form.get('advice') ?? ''));
  const values = form.getAll('conditionValue');
  const types = form.getAll('conditionType');
  const conditions = new Map<string, JsonValue>();
  form.getAll('conditionName').forEach((raw, index) => {
    const key = nonempty(raw, 'Condition name');
    const name =
      original?.conditions && Object.hasOwn(original.conditions, key)
        ? key
        : key.trim();
    if (conditions.has(name))
      throw new Error(`Condition “${name}” appears twice.`);
    const value = conditionValue(
      name,
      String(values[index]),
      String(types[index]),
    );
    const previous = original?.conditions?.[name];
    conditions.set(
      name,
      typeof previous === 'string' && previous.replace(/\r\n?/g, '\n') === value
        ? previous
        : value,
    );
  });
  const evidence = form.getAll('evidence').map(String);
  return {
    finding,
    ...(conditions.size ? { conditions: Object.fromEntries(conditions) } : {}),
    ...(advice ? { advice } : {}),
    ...(original?.evidence && evidence.length !== original.evidence.length
      ? { evidence }
      : {}),
  };
}

export function FindingFields({
  item,
  names,
  onChange,
}: {
  item?: Finding;
  names?: Record<string, string>;
  onChange: () => void;
}): React.JSX.Element {
  const [rows, setRows] = useState(() =>
    Object.entries(item?.conditions ?? {}).map(([name, value], key) => ({
      key,
      name,
      value,
    })),
  );
  const nextKey = useRef(rows.length);
  return (
    <>
      <label className="memory-field">
        Finding
        <textarea
          required
          name="finding"
          rows={2}
          defaultValue={item?.finding}
          placeholder="What changed and what happened?"
        />
      </label>
      <fieldset className="memory-condition-fields">
        <legend className="sr-only">Conditions</legend>
        <div className="memory-section-title">
          <strong>Conditions</strong>
          <button
            className="memory-action"
            type="button"
            onClick={() => {
              onChange();
              setRows([
                ...rows,
                { key: nextKey.current++, name: '', value: '' },
              ]);
            }}
          >
            <Icon name="add" />
            Add condition
          </button>
        </div>
        {rows.map(({ key, name, value }, index) => (
          <div className="memory-condition" key={key}>
            <input
              aria-label={`Condition ${index + 1} name`}
              name="conditionName"
              defaultValue={name}
              placeholder="Name"
              required
            />
            <textarea
              aria-label={`Condition ${index + 1} value`}
              name="conditionValue"
              rows={1}
              defaultValue={
                typeof value === 'string' ? value : JSON.stringify(value)
              }
              placeholder="Value"
            />
            <select
              aria-label={`Condition ${index + 1} type`}
              name="conditionType"
              defaultValue={conditionType(value)}
            >
              {['Text', 'Number', 'Boolean', 'JSON'].map((type) => (
                <option key={type}>{type}</option>
              ))}
            </select>
            <button
              type="button"
              className="memory-icon-button"
              aria-label={`Remove condition ${index + 1}`}
              onClick={() => {
                onChange();
                setRows(rows.filter((row) => row.key !== key));
              }}
            >
              <Icon name="remove" />
            </button>
          </div>
        ))}
      </fieldset>
      <label className="memory-field">
        Advice
        <textarea
          name="advice"
          rows={2}
          defaultValue={item?.advice}
          placeholder="Optional advice for the next experiment"
        />
      </label>
      {item?.evidence?.length ? (
        <fieldset className="memory-ref-fields">
          <legend>Local evidence</legend>
          <div>
            {item.evidence.map((ref) => (
              <label key={ref}>
                <input
                  type="checkbox"
                  name="evidence"
                  value={ref}
                  defaultChecked
                />
                <span title={ref}>{names?.[ref] ?? ref}</span>
              </label>
            ))}
          </div>
          <p>Keep only the evidence that still supports this finding.</p>
        </fieldset>
      ) : null}
    </>
  );
}
