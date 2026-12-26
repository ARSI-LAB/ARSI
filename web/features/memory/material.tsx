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

import React, { useCallback } from 'react';
import { readMaterial } from '../../api/memory-client';
import { QueryError } from '../../components/observation-feedback';
import { useGuardedDialog } from '../../hooks/use-guarded-dialog';
import { usePolling } from '../../hooks/use-polling';
import { Icon } from './icons';

export function Material({
  library,
  reference,
  close,
}: {
  library: string;
  reference: string;
  close: () => void;
}): React.JSX.Element {
  const dialog = useGuardedDialog(false, false, close);
  const load = useCallback(
    (signal: AbortSignal) => readMaterial(library, reference, signal),
    [library, reference],
  );
  const { data, loading, error, refresh } = usePolling(
    library + '/' + reference,
    load,
    null,
    null,
    0,
  );
  return (
    <dialog
      ref={dialog}
      className="memory-editor memory-material"
      aria-labelledby="memory-material-title"
      onCancel={close}
    >
      <header>
        <div>
          <h2 id="memory-material-title">{data?.name ?? 'Evidence'}</h2>
          <p>
            {library}
            {data ? ' · ' + data.view : ''}
          </p>
        </div>
        <button
          type="button"
          className="memory-icon-button"
          aria-label="Close evidence"
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="memory-editor-body">
        {loading ? <p role="status">Loading evidence…</p> : null}
        <QueryError error={error} refresh={refresh} />
        {data ? (
          <>
            <pre tabIndex={0}>{data.text}</pre>
            <code>{reference}</code>
          </>
        ) : null}
      </div>
    </dialog>
  );
}
