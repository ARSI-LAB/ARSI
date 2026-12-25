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

import { useState, type JSX } from 'react';
import {
  parseAgentPayload,
  parseCallDetail,
  parseCallTrace,
} from '../../api/observation-client';
import { Feedback, Preview } from '../../components/observation-feedback';
import { eventObject, eventText } from './trace-model';
import { useObservation } from './use-observation';

export function TraceResults({
  callPath,
  sequence,
  callFinished,
  responseFinished,
  main,
}: {
  callPath: string;
  sequence: number | undefined;
  callFinished: boolean;
  responseFinished: boolean;
  main: boolean;
}): JSX.Element {
  const [finalOpen, setFinalOpen] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);
  const response = useObservation(
    finalOpen && sequence !== undefined
      ? `${callPath}/trace?offset=${sequence - 1}&limit=1`
      : null,
    parseCallTrace,
    null,
    true,
  );
  const record = response.data?.items[0];
  const payload = useObservation(
    record?.payloadRef
      ? `${callPath}/agent/payloads/${record.payloadRef}`
      : null,
    parseAgentPayload,
    null,
    true,
  );
  const message = eventText(
    eventObject(record?.payloadRef ? payload.data : record?.event).text,
  );
  const result = useObservation(
    main && resultOpen ? callPath : null,
    parseCallDetail,
    callFinished ? null : 4000,
    callFinished,
  );
  return (
    <>
      <details
        className="inspector-inputs"
        onToggle={(event) => setFinalOpen(event.currentTarget.open)}
      >
        <summary>Final response</summary>
        {finalOpen ? (
          <div className="inspector-input-view">
            <Feedback {...response} />
            <Feedback {...payload} />
            {message ? (
              <pre tabIndex={0}>{message}</pre>
            ) : !response.loading &&
              !payload.loading &&
              !response.error &&
              !payload.error ? (
              <p className="muted">
                {responseFinished
                  ? 'No final response was recorded.'
                  : 'Waiting for a final response.'}
              </p>
            ) : null}
          </div>
        ) : null}
      </details>
      {main ? (
        <details
          className="inspector-inputs"
          onToggle={(event) => setResultOpen(event.currentTarget.open)}
        >
          <summary>Structured result</summary>
          {resultOpen ? (
            <div className="inspector-input-view">
              <Feedback {...result} />
              {result.data?.error ? (
                <p className="error-notice">{result.data.error}</p>
              ) : null}
              {result.data ? (
                <>
                  <pre tabIndex={0}>
                    {result.data.output?.text ??
                      (callFinished
                        ? 'No structured result was saved.'
                        : 'Waiting for the structured result.')}
                  </pre>
                  {result.data.output?.truncated ? (
                    <small>Truncated preview</small>
                  ) : null}
                  {result.data.input ? (
                    <details className="trace-input-disclosure">
                      <summary>Agent task</summary>
                      <Preview label="Task" value={result.data.input} />
                    </details>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
        </details>
      ) : null}
    </>
  );
}
