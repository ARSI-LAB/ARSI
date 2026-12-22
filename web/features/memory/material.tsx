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
