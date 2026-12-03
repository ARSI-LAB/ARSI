import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Reveal the active tab horizontally without changing the document scroll or focus. */
export function useActiveTab(
  view: string,
): RefObject<HTMLAnchorElement | null> {
  const activeTab = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    const link = activeTab.current;
    const bar = link?.parentElement;
    if (!link || !bar) return;
    const reveal = (): void => {
      if (bar.scrollWidth <= bar.clientWidth) return;
      const tab = link.getBoundingClientRect();
      const bounds = bar.getBoundingClientRect();
      if (tab.left < bounds.left) bar.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right)
        bar.scrollLeft += tab.right - bounds.right;
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(bar);
    return () => resize.disconnect();
  }, [view]);
  return activeTab;
}
