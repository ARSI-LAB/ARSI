import { useEffect, useRef, type RefObject } from 'react';

/** Native modal focus containment, plus protection against closing a tab with a draft. */
export function useGuardedDialog(
  dirty: boolean,
  saving: boolean,
  close: () => void,
): RefObject<HTMLDialogElement | null> {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!dirty && !saving) return;
    const guard = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty, saving]);
  useEffect(() => {
    // popstate runs before the hash router can unmount the editor on Back.
    const original = window.location.href;
    function navigate(): void {
      if (window.location.href === original) return;
      if (saving || (dirty && !window.confirm('Discard unsaved changes?'))) {
        window.history.pushState(window.history.state, '', original);
        return;
      }
      close();
    }
    window.addEventListener('popstate', navigate);
    return () => window.removeEventListener('popstate', navigate);
  }, [dirty, saving, close]);
  return dialog;
}
